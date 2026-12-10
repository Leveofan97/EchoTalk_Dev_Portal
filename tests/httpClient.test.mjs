import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createHttpClient } from '../src/api/httpClient.ts'

const baseUrl = 'https://api.example.test:8443'
const json = (body, status = 200, headers = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  })
const setup = (reply = () => json({ ok: true })) => {
  const calls = []
  let tokenReads = 0
  const request = createHttpClient({
    baseUrl,
    getUserToken: () => {
      tokenReads++
      return 'user-test-token'
    },
    fetcher: async (url, init) => {
      calls.push({ url, ...init })
      return reply(url, init)
    },
  })
  return { request, calls, tokenReads: () => tokenReads }
}

test('direct objects, arrays, envelopes and 204 retain the existing data contract', async () => {
  for (const [body, expected] of [
    [
      { id: 7, name: 'bot' },
      { id: 7, name: 'bot' },
    ],
    [[{ id: 7 }], [{ id: 7 }]],
    [{ data: false }, false],
    [{ data: null }, null],
    [{ data: 7, hasOwnProperty: false }, 7],
    [{ 2: 'b', status: 'ok', hasOwnProperty: null }, ['b']],
    [{ 3: 'c', 1: 'a', status: 'ok' }, ['a', 'c']],
  ]) {
    const { request } = setup(() => json(body))
    assert.deepEqual(await request('/dev/bots'), { status: 200, data: expected })
  }
  const { request } = setup(() => new Response(null, { status: 204 }))
  assert.deepEqual(await request('/dev/bots/7/commands/2', { method: 'DELETE' }), { status: 204 })
})

test('server pagination and request trace survive unwrapping without synthesizing cursor', async () => {
  const meta = { after_seq: 10, next_after_seq: 40, limit: 50, has_more: false }
  const data = [{ seq: 14 }]
  const { request } = setup(() => json({ data, meta }, 200, { 'X-Request-ID': 'req-test' }))
  assert.deepEqual(await request('/dev/installations/1/events'), {
    status: 200,
    data,
    meta,
    traceId: 'req-test',
  })
})

test('anonymous catalog/login requests do not read user token or send cookies', async () => {
  const { request, calls, tokenReads } = setup()
  await request('/api/public-bots', { auth: { mode: 'none' } })
  await request('/login', {
    method: 'POST',
    auth: { mode: 'none' },
    body: { email: 'test@example.test' },
  })
  assert.equal(tokenReads(), 0)
  for (const call of calls) {
    assert.equal(call.headers.has('Authorization'), false)
    assert.equal(call.credentials, 'omit')
    assert.equal(call.redirect, 'error')
  }
})

test('user, explicit refresh token and bot token remain separated', async () => {
  const { request, calls, tokenReads } = setup()
  await request('/dev/bots')
  await request('/refresh', { method: 'POST', auth: { mode: 'user', token: 'old-user-token' } })
  await request('/bot/me', { auth: { mode: 'bot', token: 'bot-test-token' } })
  assert.deepEqual(
    calls.map((c) => c.headers.get('Authorization')),
    ['user-test-token', 'old-user-token', 'Bearer bot-test-token'],
  )
  assert.equal(tokenReads(), 1)
})

test('missing user token fails locally; explicit empty bot token never falls back to user token', async () => {
  let calls = 0
  const request = createHttpClient({
    baseUrl,
    getUserToken: () => null,
    fetcher: async () => {
      calls++
      return json({})
    },
  })
  for (const auth of [{ mode: 'user' }, { mode: 'bot', token: '' }]) {
    const result = await request('/dev/bots', { auth })
    assert.equal(result.status, 401)
    assert.equal(result.code, 'authentication_required')
  }
  assert.equal(calls, 0)
})

test('authorization header override, foreign URLs and ambiguous path forms are rejected before fetch', async () => {
  const { request, calls } = setup()
  for (const path of [
    'https://other.example.test/a',
    '//other.example.test/a',
    '/\\other.example.test/a',
    '/a\n',
    '/a#fragment',
  ]) {
    assert.equal((await request(path)).code, 'invalid_endpoint')
  }
  for (const mode of ['none', 'user']) {
    assert.equal(
      (
        await request('/api/public-bots', {
          auth: { mode },
          headers: { authorization: 'override' },
        })
      ).code,
      'invalid_auth_header',
    )
  }
  assert.equal(calls.length, 0)
  const invalidConfig = createHttpClient({
    baseUrl: 'https://api.example.test/path',
    getUserToken: () => {
      throw new Error('must not read token')
    },
    fetcher: async () => {
      throw new Error('must not fetch')
    },
  })
  assert.equal((await invalidConfig('/dev/bots')).code, 'invalid_api_config')
})

test('JSON scalar bodies and multipart forms retain correct serialization', async () => {
  const { request, calls } = setup()
  await request('/dev/bots', { method: 'POST', body: false })
  assert.equal(calls[0].body, 'false')
  assert.equal(calls[0].headers.get('Content-Type'), 'application/json')
  const form = new FormData()
  form.set('name', 'example')
  await request('/dev/bots', {
    method: 'POST',
    body: form,
    headers: { 'Content-Type': 'multipart/form-data' },
  })
  assert.equal(calls[1].body, form)
  assert.equal(calls[1].headers.has('Content-Type'), false)
})

test('legacy string errors and status codes remain usable by existing views', async () => {
  for (const status of [400, 401, 403, 404, 409, 440]) {
    const { request } = setup(() => json({ error: 'session_inactive' }, status))
    const result = await request('/dev/bots')
    assert.equal(result.status, status)
    assert.equal(result.error, 'session_inactive')
    assert.equal(result.data, undefined)
    assert.equal(result.requires2FA, undefined)
  }
})

test('nested bot errors preserve code, details, trace and nested retry hint', async () => {
  const body = {
    error: {
      code: 'rate_limited',
      message: 'Bot runtime rate limit exceeded',
      details: { retry_after_seconds: 7 },
      trace_id: 'trace-test',
    },
  }
  const { request } = setup(() => json(body, 429))
  assert.deepEqual(await request('/bot/me', { auth: { mode: 'bot', token: 'bot-token' } }), {
    status: 429,
    error: 'Bot runtime rate limit exceeded',
    code: 'rate_limited',
    details: { retry_after_seconds: 7 },
    traceId: 'trace-test',
    retryAfterSec: 7,
  })
})

test('OAuth limiter 429 and 503 preserve top-level code and retry metadata; 5xx body not rendered', async () => {
  for (const [status, code] of [
    [429, 'rate_limited'],
    [503, 'rate_limiter_unavailable'],
  ]) {
    const { request } = setup(() =>
      json({ error: 'server-message', code, retry_after_sec: 1 }, status, {
        'Retry-After': '4',
        'X-Request-ID': 'req-test',
      }),
    )
    const result = await request('/oauth/authorize', { method: 'POST' })
    assert.equal(result.status, status)
    assert.equal(result.code, code)
    assert.equal(result.retryAfterSec, 4)
    assert.equal(result.traceId, 'req-test')
    if (status === 503) assert.doesNotMatch(result.error, /server-message/)
  }
})

test('Retry-After HTTP-date, invalid header fallback and zero are supported', async () => {
  const future = new Date(Date.now() + 30000).toUTCString()
  for (const [header, expected] of [
    [future, [28, 30]],
    ['invalid', [3, 3]],
    ['0', [0, 0]],
  ]) {
    const { request } = setup(() =>
      json({ error: 'rate limited', retry_after_sec: 3 }, 429, { 'Retry-After': header }),
    )
    const result = await request('/dev/bots')
    assert.ok(result.retryAfterSec >= expected[0] && result.retryAfterSec <= expected[1])
  }
})

test('only a valid anonymous login 401 can produce a 2FA challenge', async () => {
  const payload = { requires2FA: true, userId: 42, message: '2FA required' }
  const { request } = setup(() => json(payload, 401))
  assert.deepEqual(await request('/login', { method: 'POST', auth: { mode: 'none' } }), {
    status: 401,
    error: '2FA required',
    requires2FA: true,
    userId: '42',
  })
  assert.equal((await request('/dev/bots')).requires2FA, undefined)
  const malformed = setup(() => json({ ...payload, userId: null }, 401))
  assert.equal(
    (await malformed.request('/login', { method: 'POST', auth: { mode: 'none' } })).requires2FA,
    undefined,
  )
})

test('malformed success JSON or HTML is not accepted as empty success', async () => {
  for (const body of ['<html>SPA fallback</html>', '', 'null', 'true', '"text"']) {
    const { request } = setup(() => new Response(body, { status: 200 }))
    const result = await request('/dev/bots')
    assert.equal(result.status, 200)
    assert.equal(result.code, 'invalid_response')
    assert.ok(result.error)
    assert.equal(result.data, undefined)
  }
})

test('non-JSON HTTP errors preserve status and never render raw HTML', async () => {
  const { request } = setup(
    () =>
      new Response('<html>internal proxy details</html>', {
        status: 503,
        headers: { 'Retry-After': '8' },
      }),
  )
  const result = await request('/dev/bots')
  assert.equal(result.status, 503)
  assert.equal(result.retryAfterSec, 8)
  assert.doesNotMatch(result.error, /internal proxy details/)
})

const waitForAbort = (signal) =>
  new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), {
      once: true,
    })
  })

test('timeout covers fetch headers', async () => {
  const { request, calls } = setup((_url, init) => waitForAbort(init.signal))
  assert.deepEqual(await request('/dev/bots', { timeout: 15 }), {
    status: 0,
    code: 'timeout',
    error: 'timeout',
  })
  assert.equal(calls.length, 1)
})

test('timeout remains active after headers while response body is pending', async () => {
  const { request, calls } = setup((_url, init) => ({
    status: 200,
    ok: true,
    headers: new Headers(),
    json: () => waitForAbort(init.signal),
  }))
  assert.deepEqual(await request('/dev/bots', { timeout: 15 }), {
    status: 0,
    code: 'timeout',
    error: 'timeout',
  })
  assert.equal(calls.length, 1)
})

test('network failure is a safe error with no mutation retry', async () => {
  const { request, calls } = setup(() => {
    throw new Error('secret-test-token')
  })
  const result = await request('/dev/bots', { method: 'POST', body: { name: 'test' } })
  assert.equal(result.code, 'network_error')
  assert.equal(result.status, 0)
  assert.doesNotMatch(result.error, /secret-test-token/)
  assert.equal(calls.length, 1)
})

test('application call sites use explicit auth and no unused server token exchange helpers', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const bots = read('../src/api/bots.ts')
  const auth = read('../src/stores/auth.ts')
  assert.match(bots, /getPublicBots:[^\n]*mode: 'none'/)
  assert.match(bots, /getPublicBotInfo:[\s\S]*?api\.get<PublicBotDetail>[^\n]*mode: 'none'/)
  assert.match(bots, /auth: \{ mode: 'bot', token \}/)
  assert.doesNotMatch(bots, /exchangeToken:|refreshBotToken:|client_secret: string\n  redirect_uri/)
  assert.match(auth, /'\/login', \{\s*method: 'POST',\s*auth: \{ mode: 'none' \}/)
  assert.match(auth, /auth: \{ mode: 'user', token: oldToken \}/)
  assert.match(auth, /auth: \{ mode: 'user', token: currentToken \}/)
})
