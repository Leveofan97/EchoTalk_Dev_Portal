import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createHttpClient } from '../src/api/httpClient.ts'
import { createPasswordLoginFlow } from '../src/utils/passwordLoginFlow.ts'

const credentials = { email: ' person@example.test ', password: ' pass-test! ', remember: true }
const user = { id: 42, token: 'test-jwt', sessionId: 'test-session' }
const json = (body, status = 200) => new Response(JSON.stringify(body), { status })
const challenge = () => json({ requires2FA: true, userId: 42, message: 'Требуется 2FA' }, 401)
const success = () => json(user)
const deferred = () => {
  let resolve
  const promise = new Promise((r) => { resolve = r })
  return { promise, resolve }
}

function setup(...replies) {
  const state = { pending2FA: null, isLoading: false, error: null }
  const calls = []
  const sessions = []
  const request = createHttpClient({
    baseUrl: 'https://api.example.test',
    getUserToken: () => { throw new Error('anonymous login must not read JWT') },
    fetcher: async (url, init) => {
      calls.push({ url, method: init.method, authorization: init.headers.get('Authorization'), credentials: init.credentials, body: JSON.parse(init.body) })
      const reply = replies.shift()
      if (!reply) throw new Error('unexpected network call')
      return reply()
    },
  })
  const flow = createPasswordLoginFlow(state,
    body => request('/login', { method: 'POST', auth: { mode: 'none' }, body }),
    (data, remember) => sessions.push({ data, remember }))
  return { state, flow, calls, sessions }
}

test('ordinary login commits an issued session and preserves password bytes', async () => {
  const { flow, state, calls, sessions } = setup(success)
  assert.deepEqual(await flow.login(credentials), { success: true })
  assert.deepEqual(calls, [{ url: 'https://api.example.test/login', method: 'POST', authorization: null, credentials: 'omit', body: { email: 'person@example.test', password: ' pass-test! ', twoFACode: '', backup_code: '' } }])
  assert.deepEqual(sessions, [{ data: user, remember: true }])
  assert.deepEqual(state, { pending2FA: null, isLoading: false, error: null })
})

test('401 challenge does not create a session or retain password/code in flow state', async () => {
  const { flow, state, sessions } = setup(challenge)
  assert.deepEqual(await flow.login(credentials), { requires2FA: true })
  assert.deepEqual(state, { pending2FA: { userId: '42', email: 'person@example.test', remember: true }, isLoading: false, error: null })
  assert.equal(sessions.length, 0)
  assert.doesNotMatch(JSON.stringify(state), /pass-test|twoFACode|backup_code/)
})

test('TOTP sends the original password, exact email and six-digit code including leading zero', async () => {
  const { flow, state, calls, sessions } = setup(challenge, success)
  await flow.login(credentials)
  assert.deepEqual(await flow.complete2FA(credentials.password, '012345'), { success: true })
  assert.deepEqual(calls[1].body, { email: 'person@example.test', password: credentials.password, twoFACode: '012345', backup_code: '' })
  assert.equal(calls[1].authorization, null)
  assert.equal(sessions.length, 1)
  assert.equal(sessions[0].remember, true)
  assert.equal(state.pending2FA, null)
})

test('backup code is sent only in backup_code and remember=false is preserved', async () => {
  const { flow, calls, sessions } = setup(challenge, success)
  await flow.login({ ...credentials, remember: false })
  assert.deepEqual(await flow.complete2FA(credentials.password, ' ABCD-EFGHJKLMNPQ ', true), { success: true })
  assert.deepEqual(calls[1].body, { email: 'person@example.test', password: credentials.password, twoFACode: '', backup_code: 'ABCD-EFGHJKLMNPQ' })
  assert.equal(sessions[0].remember, false)
})

test('invalid TOTP stays on challenge, displays server error and allows explicit retry', async () => {
  const { flow, state, sessions, calls } = setup(challenge, () => json({ error: 'Неверный код 2FA' }, 401), success)
  await flow.login(credentials)
  assert.deepEqual(await flow.complete2FA(credentials.password, '111111'), { error: 'Неверный код 2FA' })
  assert.equal(state.pending2FA.userId, '42')
  assert.equal(state.error, 'Неверный код 2FA')
  assert.equal(sessions.length, 0)
  assert.equal(calls.length, 2)
  assert.deepEqual(await flow.complete2FA(credentials.password, '222222'), { success: true })
  assert.equal(state.error, null)
})

test('used backup code is rejected without creating a session; switching to TOTP works', async () => {
  const { flow, state, calls, sessions } = setup(challenge, () => json({ error: 'Неверный или использованный резервный код' }, 401), success)
  await flow.login(credentials)
  assert.ok((await flow.complete2FA(credentials.password, 'ABCD-EFGHJKLMNPQ', true)).error)
  assert.equal(sessions.length, 0)
  assert.ok(state.pending2FA)
  assert.deepEqual(await flow.complete2FA(credentials.password, '123456'), { success: true })
  assert.equal(calls[2].body.backup_code, '')
})

test('empty password or invalid factor cannot produce a second request', async () => {
  const { flow, calls } = setup(challenge)
  await flow.login(credentials)
  for (const [password, code, backup] of [['', '123456', false], ['p', '', false], ['p', '12345', false], ['p', '12345x', false], ['p', '  ', true], ['p', 'x'.repeat(129), true]]) {
    assert.ok((await flow.complete2FA(password, code, backup)).error)
  }
  assert.equal(calls.length, 1)
})

test('missing login credentials fail locally; wrong credentials are not a challenge', async () => {
  const { flow, state, calls, sessions } = setup(() => json({ error: 'Некорректный пароль' }, 400))
  assert.ok((await flow.login({ ...credentials, password: '' })).error)
  assert.equal(calls.length, 0)
  assert.deepEqual(await flow.login(credentials), { error: 'Некорректный пароль' })
  assert.equal(state.pending2FA, null)
  assert.equal(sessions.length, 0)
})

test('ordinary 401 and malformed 2FA challenges never enter the second step', async () => {
  const { flow, state, sessions } = setup(
    () => json({ error: 'Unauthorized' }, 401),
    () => json({ requires2FA: true, userId: null }, 401),
    () => json({ requires2FA: true, userId: 42 }, 200),
  )
  for (let i = 0; i < 3; i++) {
    assert.ok((await flow.login(credentials)).error)
    assert.equal(state.pending2FA, null)
  }
  assert.equal(sessions.length, 0)
})

test('repeated challenge after submitting a factor cannot become a new challenge', async () => {
  const { flow, state, sessions } = setup(challenge, () => json({ requires2FA: true, userId: 99 }, 401))
  await flow.login(credentials)
  assert.ok((await flow.complete2FA(credentials.password, '123456')).error)
  assert.equal(state.pending2FA.userId, '42')
  assert.equal(sessions.length, 0)
})

test('malformed success response never commits an authenticated session', async () => {
  const { flow, sessions } = setup(...[
    { ...user, token: '' }, { ...user, sessionId: undefined }, { ...user, id: '42' }, { ...user, id: -1 }, { ...user, id: Number.MAX_SAFE_INTEGER + 1 },
  ].map(body => () => json(body)), () => json(user, 201))
  for (let i = 0; i < 6; i++) assert.ok((await flow.login(credentials)).error)
  assert.equal(sessions.length, 0)
})

test('successful second factor for a different user is rejected and clears challenge', async () => {
  const { flow, state, sessions } = setup(challenge, () => json({ ...user, id: 43 }))
  await flow.login(credentials)
  assert.ok((await flow.complete2FA(credentials.password, '123456')).error)
  assert.equal(state.pending2FA, null)
  assert.equal(sessions.length, 0)
})

test('cancel and fresh page cannot resume challenge without a new login', async () => {
  const { flow, state, calls } = setup(challenge)
  await flow.login(credentials)
  flow.cancel()
  assert.deepEqual(state, { pending2FA: null, isLoading: false, error: null })
  assert.ok((await flow.complete2FA(credentials.password, '123456')).error)
  assert.equal(calls.length, 1)
  const fresh = setup()
  assert.ok((await fresh.flow.complete2FA(credentials.password, '123456')).error)
  assert.equal(fresh.calls.length, 0)
})

test('duplicate submit while login or second factor is in flight does not send extra requests', async () => {
  const first = deferred(), second = deferred()
  const { flow, calls } = setup(() => first.promise, () => second.promise)
  const login = flow.login(credentials)
  assert.deepEqual(await flow.login(credentials), { cancelled: true })
  first.resolve(challenge())
  await login
  const verify = flow.complete2FA(credentials.password, '123456')
  assert.deepEqual(await flow.complete2FA(credentials.password, '123456'), { cancelled: true })
  second.resolve(success())
  assert.deepEqual(await verify, { success: true })
  assert.equal(calls.length, 2)
})

test('late challenge after cancel cannot restore pending state or release newer login', async () => {
  const old = deferred(), newer = deferred()
  const { flow, state, sessions } = setup(() => old.promise, () => newer.promise)
  const first = flow.login(credentials)
  flow.cancel()
  const second = flow.login({ ...credentials, email: 'second@example.test' })
  old.resolve(challenge())
  assert.deepEqual(await first, { cancelled: true })
  assert.equal(state.pending2FA, null)
  assert.equal(state.isLoading, true)
  newer.resolve(success())
  await second
  assert.equal(sessions.length, 1)
})

test('late successful second factor after cancellation does not commit session', async () => {
  const pending = deferred()
  const { flow, state, sessions } = setup(challenge, () => pending.promise)
  await flow.login(credentials)
  const verify = flow.complete2FA(credentials.password, '123456')
  flow.cancel()
  pending.resolve(success())
  assert.deepEqual(await verify, { cancelled: true })
  assert.equal(sessions.length, 0)
  assert.equal(state.pending2FA, null)
})

test('429, 503 and network failure do not retry mutations or drop the challenge', async () => {
  const { flow, calls, state, sessions } = setup(challenge,
    () => json({ error: 'rate limited' }, 429),
    () => json({ error: 'secret internal detail' }, 503),
    () => { throw new Error('secret network detail') })
  await flow.login(credentials)
  for (let i = 0; i < 3; i++) {
    assert.ok((await flow.complete2FA(credentials.password, '123456')).error)
    assert.ok(state.pending2FA)
    assert.equal(state.isLoading, false)
    assert.doesNotMatch(state.error, /secret/)
  }
  assert.equal(calls.length, 4)
  assert.equal(sessions.length, 0)
})

test('Vue/store wiring: no persisted challenge, password stays in modal, reset on close/back/unmount', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8')
  const store = read('../src/stores/auth.ts')
  const modal = read('../src/components/auth/LoginModal.vue')
  assert.match(store, /localStorage\.removeItem\(PENDING_2FA_KEY\)/)
  assert.match(store, /sessionStorage\.removeItem\(PENDING_2FA_KEY\)/)
  assert.doesNotMatch(store, /(?:localStorage|sessionStorage)\.(?:setItem|getItem)\(PENDING_2FA_KEY/)
  assert.match(store, /createPasswordLoginFlow\(\s*loginState,/)
  assert.match(store, /const logout = async \(\) => \{\s*cancel2FA\(\)/)
  assert.match(modal, /let pendingPassword = ''/)
  assert.match(modal, /pendingPassword = password/)
  assert.match(modal, /authStore\.complete2FA\(pendingPassword, code, isBackup\)/)
  assert.match(modal, /const clearSensitiveFields = \(\) => \{[\s\S]*?pendingPassword = ''/)
  assert.match(modal, /onBeforeUnmount\(resetAttempt\)/)
  assert.match(modal, /watch\(\(\) => props\.isOpen, \(\) => \{\s*resetAttempt\(\)/)
  assert.match(modal, /const handleCancel2FA = \(\) => \{[\s\S]*?resetAttempt\(\)/)
  assert.match(modal, /const close = \(\) => \{[\s\S]*?resetAttempt\(\)\s*emit\('close'\)/)
  assert.doesNotMatch(modal, /(?:localStorage|sessionStorage)\.setItem/)
})
