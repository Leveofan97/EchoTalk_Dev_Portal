import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  createSessionLifecycle,
  createSessionHttpFence,
  sessionFromResponse,
  SESSION_KEY,
  SESSION_STORAGE_KEY,
} from '../src/utils/sessionLifecycle.ts'
import { createHttpClient } from '../src/api/httpClient.ts'

const data = (id = 1, token = `jwt-${id}`, sessionId = `sid-${id}`) => ({
  id,
  token,
  sessionId,
  login: `user-${id}`,
  email: `${id}@example.test`,
})
const ok = (id = 1, token = `jwt-${id}-new`, sid = `sid-${id}`) => ({
  status: 200,
  data: data(id, token, sid),
})
const denied = (status) => ({ status, error: 'request failed' })
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const tick = () => Promise.resolve()
const memory = () => {
  const values = new Map()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  }
}
function harness({
  local = memory(),
  tab = memory(),
  refresh = async () => ok(),
  revoke = async () => ({ status: 200 }),
} = {}) {
  let session = null
  const boundaries = [],
    refreshes = [],
    revokes = []
  const lifecycle = createSessionLifecycle({
    getSession: () => session,
    setSession: (value) => {
      session = value
    },
    boundary: (reason) => boundaries.push(reason),
    storage: (mode) => (mode === 'persistent' ? local : tab),
    refresh: (token) => {
      refreshes.push(token)
      return refresh(token)
    },
    revoke: (old) => {
      revokes.push(old)
      return revoke(old)
    },
  })
  const fenced = createSessionHttpFence({
    snapshot: () => ({ epoch: lifecycle.generation(), token: session?.token ?? null }),
    reject: lifecycle.reject,
  })
  return {
    lifecycle,
    local,
    tab,
    boundaries,
    refreshes,
    revokes,
    fenced,
    get session() {
      return session
    },
  }
}
const seed = (storage, key, id = 1) =>
  storage.setItem(key, JSON.stringify(sessionFromResponse(data(id))))

test('restore is single-flight; accepts only the same user and session ID and writes the new token', async () => {
  const gate = deferred(),
    h = harness({ refresh: () => gate.promise })
  seed(h.local, SESSION_KEY)
  const p = h.lifecycle.init()
  assert.equal(h.lifecycle.init(), p)
  await tick()
  assert.deepEqual(h.refreshes, ['jwt-1'])
  assert.equal(h.session, null)
  gate.resolve(ok())
  await p
  assert.equal(h.session.token, 'jwt-1-new')
  assert.equal(h.session.sessionId, 'sid-1')
  assert.equal(JSON.parse(h.local.getItem(SESSION_KEY)).token, 'jwt-1-new')
  assert.equal(h.tab.getItem(SESSION_STORAGE_KEY), null)
  assert.equal(h.lifecycle.generation(), 1)
  await h.lifecycle.init()
  assert.equal(h.refreshes.length, 1)
})

test('temporary session takes precedence; rejection never falls through to a different persistent identity', async () => {
  const h = harness({ refresh: async () => denied(440) })
  seed(h.local, SESSION_KEY, 2)
  seed(h.tab, SESSION_STORAGE_KEY)
  await h.lifecycle.init()
  assert.deepEqual(h.refreshes, ['jwt-1'])
  assert.equal(h.session, null)
  assert.equal(h.tab.getItem(SESSION_STORAGE_KEY), null)
  assert.equal(JSON.parse(h.local.getItem(SESSION_KEY)).user.id, 2)
  const reload = harness({ local: h.local, tab: h.tab })
  await reload.lifecycle.init()
  assert.deepEqual(reload.refreshes, [])
  assert.equal(reload.session, null)
})

test('invalid persisted JSON or malformed session never logs in or falls through', async () => {
  for (const raw of ['{broken', '{}', '{"token":"x","sessionId":"sid","user":{"id":0}}']) {
    const h = harness()
    h.tab.setItem(SESSION_STORAGE_KEY, raw)
    seed(h.local, SESSION_KEY, 2)
    await h.lifecycle.init()
    assert.equal(h.session, null)
    assert.equal(h.refreshes.length, 0)
    assert.equal(h.tab.getItem(SESSION_STORAGE_KEY), null)
  }
})

test('transient restore errors leave credentials for a later explicit retry without authenticating', async () => {
  for (const status of [0, 403, 429, 503]) {
    let n = 0
    const h = harness({ refresh: async () => (++n === 1 ? denied(status) : ok()) })
    seed(h.local, SESSION_KEY)
    await h.lifecycle.init()
    assert.equal(h.session, null)
    assert.ok(h.local.getItem(SESSION_KEY))
    assert.equal(h.boundaries.length, 0)
    await h.lifecycle.init()
    assert.equal(h.session.token, 'jwt-1-new')
    assert.equal(h.refreshes.length, 2)
  }
})

test('refresh rejection invalidates the remembered session and cannot retry automatically', async () => {
  for (const status of [401, 440]) {
    const h = harness({ refresh: async () => denied(status) })
    seed(h.local, SESSION_KEY)
    await h.lifecycle.init()
    await h.lifecycle.init()
    assert.equal(h.session, null)
    assert.equal(h.local.getItem(SESSION_KEY), null)
    assert.deepEqual(h.boundaries, ['expired'])
    assert.equal(h.refreshes.length, 1)
  }
})

test('refresh response cannot switch account, change session ID or persist malformed credentials', async () => {
  for (const result of [
    ok(2),
    ok(1, 'new', 'different-sid'),
    { status: 200, data: { id: 1, token: '', sessionId: 'sid-1' } },
    { status: 200 },
  ]) {
    const h = harness({ refresh: async () => result })
    seed(h.local, SESSION_KEY)
    await h.lifecycle.init()
    assert.equal(h.session, null)
    assert.equal(h.local.getItem(SESSION_KEY), null)
  }
})

test('logout during refresh clears immediately, revokes the captured old session, never restores late success', async () => {
  const gate = deferred(),
    revokeGate = deferred(),
    h = harness({ refresh: () => gate.promise, revoke: () => revokeGate.promise })
  seed(h.local, SESSION_KEY)
  const p = h.lifecycle.init()
  await tick()
  const out = h.lifecycle.logout()
  assert.equal(h.local.getItem(SESSION_KEY), null)
  assert.equal(h.session, null)
  assert.equal(h.revokes[0].token, 'jwt-1')
  assert.equal(h.revokes[0].sessionId, 'sid-1')
  gate.resolve(ok())
  await p
  assert.equal(h.session, null)
  revokeGate.resolve({ status: 200 })
  assert.equal(await out, true)
  assert.deepEqual(h.boundaries, ['logout'])
})

test('logout failure cannot clear account B or overwrite its storage after delayed response', async () => {
  const gate = deferred(),
    h = harness({ revoke: () => gate.promise })
  h.lifecycle.commit(data(1), true)
  const out = h.lifecycle.logout()
  assert.equal(h.session, null)
  assert.equal(h.local.getItem(SESSION_KEY), null)
  h.lifecycle.commit(data(2), false)
  gate.resolve(denied(503))
  assert.equal(await out, false)
  assert.equal(h.session.user.id, 2)
  assert.equal(JSON.parse(h.tab.getItem(SESSION_STORAGE_KEY)).user.id, 2)
  assert.deepEqual(
    h.revokes.map((s) => s.user.id),
    [1],
  )
})

test('logout confirmation distinguishes success/inactive from invalid token or unavailable backend', async () => {
  for (const [result, expected] of [
    [{ status: 200 }, true],
    [{ status: 204 }, true],
    [denied(440), true],
    [denied(401), false],
    [denied(403), false],
    [denied(503), false],
    [denied(0), false],
  ]) {
    const h = harness({ revoke: async () => result })
    h.lifecycle.commit(data(), true)
    assert.equal(await h.lifecycle.logout(), expected)
    assert.equal(h.session, null)
    assert.equal(h.local.getItem(SESSION_KEY), null)
  }
})

test('manual login supersedes an in-flight restore; stale result cannot replace a new account', async () => {
  const gate = deferred(),
    h = harness({ refresh: () => gate.promise })
  seed(h.local, SESSION_KEY)
  const p = h.lifecycle.init()
  await tick()
  assert.equal(h.lifecycle.beginLogin(), true)
  h.lifecycle.commit(data(2), false)
  gate.resolve(ok())
  await p
  assert.equal(h.session.user.id, 2)
  assert.equal(h.local.getItem(SESSION_KEY), null)
  assert.equal(h.lifecycle.beginLogin(), false)
})

test('a deferred refresh is not sent after logout before its scheduled start', async () => {
  const h = harness()
  seed(h.local, SESSION_KEY)
  const restore = h.lifecycle.init()
  await h.lifecycle.logout()
  await restore
  assert.equal(h.refreshes.length, 0)
  assert.equal(h.session, null)
  assert.equal(h.revokes.length, 1)
})

test('same remembered session token rotation in another tab does not switch account', async () => {
  const h = harness()
  h.lifecycle.commit(data(), true)
  h.local.setItem(SESSION_KEY, JSON.stringify(sessionFromResponse(data(1, 'different-token'))))
  assert.equal(h.lifecycle.storageChanged(), false)
  assert.equal(h.session.user.id, 1)
})

test('other tab removes or replaces remembered account; old tab clears state without adopting or deleting replacement', async () => {
  for (const replacement of [null, JSON.stringify(sessionFromResponse(data(2)))]) {
    const h = harness()
    h.lifecycle.commit(data(), true)
    if (replacement) h.local.setItem(SESSION_KEY, replacement)
    else h.local.removeItem(SESSION_KEY)
    assert.equal(h.lifecycle.storageChanged(), true)
    assert.equal(h.session, null)
    assert.equal(h.local.getItem(SESSION_KEY), replacement)
    assert.equal(h.boundaries.at(-1), 'storage_changed')
    const reload = harness({ local: h.local, tab: h.tab })
    await reload.lifecycle.init()
    assert.equal(reload.refreshes.length, 0)
  }
})

test('storage replacement during refresh is detected even before storage event delivery', async () => {
  const gate = deferred(),
    h = harness({ refresh: () => gate.promise })
  seed(h.local, SESSION_KEY)
  const p = h.lifecycle.init()
  await tick()
  seed(h.local, SESSION_KEY, 2)
  gate.resolve(ok())
  await p
  assert.equal(h.session, null)
  assert.equal(JSON.parse(h.local.getItem(SESSION_KEY)).user.id, 2)
  assert.equal(h.boundaries.at(-1), 'storage_changed')
})

test('storage replacement between transient restore attempts never silently switches identity', async () => {
  const h = harness({ refresh: async () => denied(503) })
  seed(h.local, SESSION_KEY)
  await h.lifecycle.init()
  seed(h.local, SESSION_KEY, 2)
  await h.lifecycle.init()
  assert.deepEqual(h.refreshes, ['jwt-1'])
  assert.equal(h.session, null)
  assert.equal(JSON.parse(h.local.getItem(SESSION_KEY)).user.id, 2)
})

test('temporary sessions are tab-local and logout never removes an unrelated remembered identity', async () => {
  const h = harness()
  h.lifecycle.commit(data(), false)
  seed(h.local, SESSION_KEY, 2)
  assert.equal(h.lifecycle.storageChanged(), false)
  assert.equal(h.session.user.id, 1)
  await h.lifecycle.logout()
  assert.equal(JSON.parse(h.local.getItem(SESSION_KEY)).user.id, 2)
  const reload = harness({ local: h.local, tab: h.tab })
  await reload.lifecycle.init()
  assert.equal(reload.refreshes.length, 0)
})

test('storage denied: no crash, usable in-memory login and immediate logout', async () => {
  const unavailable = {
    getItem: () => {
      throw Error('disabled')
    },
    setItem: () => {
      throw Error('disabled')
    },
    removeItem: () => {
      throw Error('disabled')
    },
  }
  const h = harness({ local: unavailable, tab: unavailable })
  await h.lifecycle.init()
  assert.equal(h.lifecycle.beginLogin(), true)
  h.lifecycle.commit(data(), true)
  assert.equal(h.session.user.id, 1)
  assert.equal(await h.lifecycle.logout(), true)
  assert.equal(h.session, null)
})

test('partially failed persistence does not restore an older identity after reload', async () => {
  const local = memory(),
    tab = memory()
  seed(local, SESSION_KEY, 2)
  const originalSet = tab.setItem
  tab.setItem = (key, value) => {
    if (key === SESSION_STORAGE_KEY) throw Error('quota')
    originalSet(key, value)
  }
  const h = harness({ local, tab })
  h.lifecycle.beginLogin()
  h.lifecycle.commit(data(), false)
  assert.equal(h.session.user.id, 1)
  seed(local, SESSION_KEY, 2)
  const reload = harness({ local, tab })
  await reload.lifecycle.init()
  assert.equal(reload.refreshes.length, 0)
})

test('login response mapping never persists arbitrary top-level secret fields', () => {
  const mapped = sessionFromResponse({
    ...data(),
    password: 'forbidden',
    backup_code: 'forbidden',
    client_secret: 'forbidden',
  })
  assert.doesNotMatch(JSON.stringify(mapped), /forbidden|password|backup_code|client_secret/)
  assert.equal(sessionFromResponse({ ...data(), id: -1 }), null)
})

test('current-user 401/440 clears session once, but anonymous, bot and explicit-token errors never do', async () => {
  for (const status of [401, 440]) {
    const h = harness()
    h.lifecycle.commit(data(), true)
    for (const auth of [
      { mode: 'none' },
      { mode: 'bot', token: 'bot-token' },
      { mode: 'user', token: 'old-token' },
    ]) {
      await h.fenced(
        async (options) => {
          assert.deepEqual(options.auth, auth)
          return denied(status)
        },
        { auth },
      )
      assert.equal(h.session.user.id, 1)
    }
    await h.fenced(async (options) => {
      assert.deepEqual(options.auth, { mode: 'user', token: 'jwt-1' })
      return denied(status)
    }, {})
    assert.equal(h.session, null)
    assert.equal(h.local.getItem(SESSION_KEY), null)
    assert.equal(h.boundaries.filter((r) => r === 'expired').length, 1)
  }
})

test('403, 429, 503 and network failures from a protected request do not clear a valid session or retry', async () => {
  const h = harness()
  h.lifecycle.commit(data(), true)
  let calls = 0
  for (const status of [403, 429, 503, 0]) {
    const result = await h.fenced(async () => {
      calls++
      return denied(status)
    }, {})
    assert.equal(result.status, status)
    assert.equal(h.session.user.id, 1)
  }
  assert.equal(calls, 4)
  assert.equal(h.refreshes.length, 0)
})

test('old success, secret and unauthorized responses cannot cross A to B or invalidate B', async () => {
  for (const result of [
    { status: 200, data: { client_secret: 'private-A' } },
    denied(401),
    denied(440),
  ]) {
    const h = harness()
    h.lifecycle.commit(data(), true)
    const gate = deferred()
    const request = h.fenced(() => gate.promise, {})
    await h.lifecycle.logout()
    h.lifecycle.commit(data(2), false)
    gate.resolve(result)
    const old = await request
    assert.equal(old.code, 'stale_session')
    assert.equal(old.data, undefined)
    assert.equal(h.session.user.id, 2)
    assert.doesNotMatch(JSON.stringify(old), /private-A/)
  }
})

test('same account re-login is still a new generation; old response is rejected even with same token', async () => {
  const h = harness()
  h.lifecycle.commit(data(), true)
  const gate = deferred()
  const request = h.fenced(() => gate.promise, {})
  await h.lifecycle.logout()
  h.lifecycle.commit(data(), true)
  gate.resolve({ status: 200, data: ['stale'] })
  assert.equal((await request).code, 'stale_session')
})

test('concurrent 401 and 440 invalidate once; remaining responses are stale', async () => {
  const h = harness()
  h.lifecycle.commit(data(), true)
  const a = deferred(),
    b = deferred()
  const first = h.fenced(() => a.promise, {}),
    second = h.fenced(() => b.promise, {})
  a.resolve(denied(401))
  await first
  b.resolve(denied(440))
  assert.equal((await second).code, 'stale_session')
  assert.equal(h.boundaries.filter((r) => r === 'expired').length, 1)
})

test('real transport plus fence: no implicit user token fallback after logout, no automatic retry', async () => {
  const h = harness()
  h.lifecycle.commit(data(), true)
  const calls = []
  const transport = createHttpClient({
    baseUrl: 'https://api.example.test',
    getUserToken: () => {
      throw Error('must not fall back')
    },
    fetcher: async (url, init) => {
      calls.push(init.headers.get('Authorization'))
      return new Response(JSON.stringify({ error: 'session_inactive' }), { status: 440 })
    },
  })
  const request = () => h.fenced((options) => transport('/dev/bots', options), {})
  assert.equal((await request()).status, 440)
  assert.equal(h.session, null)
  assert.equal((await request()).code, 'authentication_required')
  assert.deepEqual(calls, ['jwt-1'])
})

test('store wiring: every private API action fences post-await commits, catch/finally and clears all private refs', () => {
  const store = readFileSync(new URL('../src/stores/bots.ts', import.meta.url), 'utf8')
  const refs = [...store.matchAll(/^  const (\w+) = ref(?:<[^\n]+?>)?\(/gm)].map((m) => m[1])
  const reset = store.split('const reset = () => {')[1].split('\n  }')[0]
  assert.deepEqual(
    refs.sort(),
    [
      'bots',
      'currentBot',
      'currentBotCredentials',
      'currentBotInstallations',
      'currentBotCommands',
      'isLoading',
      'error',
      'availableScopes',
      'serversForInstall',
      'isInstalling',
    ].sort(),
  )
  assert.doesNotMatch(
    store,
    /currentInstallationEvents|currentInstallationWebhook|currentInstallationDeliveries|currentDeliveryAttempts/,
  )
  for (const name of refs) assert.match(reset, new RegExp(`\\b${name}\\.value =`), name)
  assert.match(store, /watch\(\(\) => authStore\.sessionEpoch, reset, \{ flush: 'sync' \}\)/)
  for (const match of store.matchAll(/await botsApi\.([^\n]+)\n\s*([^\n]+)/g))
    assert.match(
      match[2],
      /requireCurrent\(epoch\)|if \(!isCurrent\(epoch\)\) return \[\]/,
      match[1],
    )
  assert.doesNotMatch(store, /finally \{\s*(isLoading|isInstalling)\.value = false/)
  assert.match(store, /await fetchBotCredentials\(botId\)\s*requireCurrent\(epoch\)/)
  assert.match(store, /await fetchBotCommands\(botId\)\s*requireCurrent\(epoch\)/)
})

test('view wiring: private route hidden, view remounted, stale OAuth callback and secret continuations guarded', () => {
  const read = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), 'utf8')
  const app = read('App.vue'),
    detail = read('views/BotDetailView.vue'),
    pub = read('views/BotPublicView.vue'),
    scope = read('composables/useSessionView.ts')
  assert.match(app, /v-if="!route.meta.requiresAuth \|\| authStore.isAuthenticated"/)
  assert.match(
    app,
    /:key="`\$\{authStore\.sessionEpoch\}:\$\{String\(route\.name\)\}:\$\{String\(route\.params\.id/,
  )
  assert.match(app, /router\.currentRoute\.value\.meta\.requiresAuth/)
  assert.match(app, /toastStore\.toasts = \[\]/)
  assert.match(scope, /onScopeDispose\(\(\) => \{ mounted = false \}\)/)
  assert.match(scope, /auth\.sessionEpoch === epoch/)
  assert.match(
    detail,
    /await botsStore\.createCredential[^\n]+\n\s*if \(!isCurrentView\(\)\) return/,
  )
  assert.match(
    detail,
    /onBeforeUnmount\(\(\) => \{\s*freshlyCreatedSecret\.value = null\s*revealedWebhookSecret\.value = null/,
  )
  assert.match(
    pub,
    /const result = await botsStore\.authorizeBotInstallation\([\s\S]*?\}\)\s*if \(!isCurrentView\(\)\) return/,
  )
  assert.match(read('components/layout/Header.vue'), /epoch === authStore\.sessionEpoch/)
  assert.match(read('router/index.ts'), /wasAuthenticated && epoch !== authStore\.sessionEpoch/)
  assert.match(read('router/index.ts'), /sessionStorage\.setItem\('redirect_after_login'/)
  assert.match(read('stores/auth.ts'), /localStorage\.removeItem\('redirect_after_login'\)/)
})
