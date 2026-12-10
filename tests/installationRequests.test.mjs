import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import {
  createInstallationRequests,
  replayPage,
  replayQuery,
} from '../src/utils/installationRequests.ts'
import { normalizeRuntimeLimits } from '../src/utils/runtimeLimits.ts'
import { runtimeHealth } from '../src/utils/botDiagnostics.ts'
import { createHttpClient } from '../src/api/httpClient.ts'

const rows = (...seqs) => seqs.map((seq) => ({ seq }))
const meta = (after, next, limit, more) => ({
  after_seq: after,
  next_after_seq: next,
  limit,
  has_more: more,
})
const deferred = () => {
  let resolve
  const promise = new Promise((r) => {
    resolve = r
  })
  return { promise, resolve }
}
const context = () => {
  let id = 'A'
  const fence = createInstallationRequests(() => id)
  return {
    ...fence,
    select(next) {
      id = next
      fence.invalidate()
    },
  }
}

test('late success after A → B → A cannot enter journal', async () => {
  const f = context(),
    gate = deferred(),
    ticket = f.begin('replay')
  let visible = []
  const pending = gate.promise.then((value) => {
    if (f.current(ticket)) visible = value
  })
  f.select('B')
  f.select('A')
  gate.resolve(rows(1))
  await pending
  assert.deepEqual(visible, [])
})
test('same installation refresh fences pending success, error and finally', () => {
  const f = context()
  const old = f.begin('replay')
  f.invalidate()
  const fresh = f.begin('replay')
  assert.equal(f.current(old), false)
  assert.equal(f.current(fresh), true)
})
test('repeat request cannot clear newer loading or error state', () => {
  const f = context()
  const first = f.begin('webhook'),
    second = f.begin('webhook')
  assert.equal(f.current(first), false)
  assert.equal(f.current(second), true)
})
test('channels are independent until context reset; collapse and delivery refresh fence attempts', () => {
  const f = context()
  const attempts = f.begin('attempts'),
    deliveries = f.begin('deliveries')
  assert.equal(f.current(attempts), true)
  f.begin('attempts')
  assert.equal(f.current(attempts), false)
  assert.equal(f.current(deliveries), true)
  f.invalidate()
  assert.equal(f.current(deliveries), false)
})
test('no selected installation or ended view cannot authorize a response', () => {
  const f = context()
  const t = f.begin('rotate')
  f.select(null)
  assert.equal(f.current(t), false)
  assert.equal(f.current(f.begin('replay')), false)
})
test('backend has_more false on final full page is not inferred as true', () => {
  assert.deepEqual(replayPage(rows(2, 8), meta(0, 8, 2, false), 0, 2).meta, meta(0, 8, 2, false))
})
test('gaps in sequence and server cursor are preserved exactly', () => {
  const result = replayPage(rows(5, 37), meta(2, 37, 2, true), 2, 2)
  assert.equal(result.meta.next_after_seq, 37)
  assert.equal(result.meta.has_more, true)
  assert.deepEqual(replayPage(rows(40), meta(37, 40, 2, false), 37, 2).data, rows(40))
})
test('empty valid result is distinct from missing/malformed result', () => {
  assert.deepEqual(replayPage([], meta(9, 9, 50, false), 9, 50).data, [])
  for (const [data, m] of [
    [undefined, meta(9, 9, 50, false)],
    [[], undefined],
    [[], meta(9, 9, 50, true)],
    [[], meta(9, 10, 50, false)],
  ])
    assert.throws(() => replayPage(data, m, 9, 50))
})
test('invalid cursors and unsafe integer JSON sequence fail closed', () => {
  for (const value of [-1, 0.1, NaN, Infinity, '', '2', Number.MAX_SAFE_INTEGER + 1])
    assert.throws(() => replayQuery(value, 50))
  for (const value of [0, 201, 2.5, '50', undefined]) assert.throws(() => replayQuery(0, value))
  assert.throws(() =>
    replayPage(
      rows(Number.MAX_SAFE_INTEGER + 1),
      meta(0, Number.MAX_SAFE_INTEGER + 1, 1, false),
      0,
      1,
    ),
  )
  assert.throws(() => replayPage(rows(3, 3), meta(0, 3, 2, false), 0, 2))
  assert.throws(() => replayPage(rows(3), meta(0, 2, 2, false), 0, 2))
  assert.throws(() => replayPage(rows(3), meta(1, 3, 2, false), 0, 2))
  assert.throws(() => replayPage(rows(3), meta(0, 3, 3, false), 0, 2))
})
test('actual HTTP transport preserves Go meta and does not turn 403 into empty events', async () => {
  const transport = createHttpClient({
    baseUrl: 'https://api.example.test',
    getUserToken: () => 'fixture',
    fetcher: async (_url, init) => {
      assert.equal(init.cache, 'no-store')
      return new Response(JSON.stringify({ data: rows(3), meta: meta(0, 3, 1, false) }), {
        status: 200,
      })
    },
  })
  const response = await transport('/dev/installations/1/events?after_seq=0&limit=1')
  assert.equal(replayPage(response.data, response.meta, 0, 1).meta.has_more, false)
  const denied = createHttpClient({
    baseUrl: 'https://api.example.test',
    getUserToken: () => 'fixture',
    fetcher: async () =>
      new Response(JSON.stringify({ error: 'event access denied' }), { status: 403 }),
  })
  const error = await denied('/dev/installations/1/events')
  assert.equal(error.status, 403)
  assert.equal(error.data, undefined)
  assert.throws(() => replayPage(error.data, error.meta, 0, 1))
})
const goLimits = {
  ID: 1,
  InstallationID: 8,
  Enabled: true,
  RequestsPerMinute: 120,
  MessagesPerMinute: 30,
  InteractionsPerMinute: 60,
  GatewaySessionsPerMinute: 10,
  GatewayConnectionsPerMinute: 20,
  MessagesPerDay: 5000,
  InteractionsPerDay: 10000,
  GatewayEventsPerDay: 50000,
  BurstMessagesLimit: 10,
  BurstMessagesWindowSec: 3,
  BurstInteractionsLimit: 20,
  BurstInteractionsWindowSec: 5,
  ViolationLimit: 50,
  ViolationWindowSec: 300,
  AutoBlockDurationSec: 600,
  BlockedUntil: null,
  BlockReason: '',
  CreatedAt: '2026-12-08T00:00:00Z',
}
test('actual Go PascalCase runtime limits normalize without false disabled or zero placeholders', () => {
  const limits = normalizeRuntimeLimits(goLimits, '8')
  assert.equal(limits.requests_per_minute, 120)
  assert.equal(limits.gateway_events_per_day, 50000)
  assert.equal(limits.auto_block_duration_sec, 600)
  assert.equal(runtimeHealth(limits, { blocked: false }), 'active')
  assert.equal(
    runtimeHealth(normalizeRuntimeLimits({ ...goLimits, Enabled: false }, 8), { blocked: false }),
    'disabled',
  )
  assert.equal(limits.blocked_until, null)
  assert.equal(limits.installation_id, 8)
})
test('runtime response wrong ID or malformed fields are not accepted as real limits', () => {
  for (const row of [
    null,
    {},
    { ...goLimits, Enabled: undefined },
    { ...goLimits, Enabled: 'true' },
    { ...goLimits, RequestsPerMinute: '120' },
    { ...goLimits, MessagesPerDay: -1 },
    { ...goLimits, InstallationID: 9 },
  ])
    assert.throws(() => normalizeRuntimeLimits(row, 8))
})
const view = readFileSync(new URL('../src/views/BotDetailView.vue', import.meta.url), 'utf8')
const store = readFileSync(new URL('../src/stores/bots.ts', import.meta.url), 'utf8')
const api = readFileSync(new URL('../src/api/bots.ts', import.meta.url), 'utf8')
test('view and store consume server meta; no length-based inference, empty-on-error or global journal cache', () => {
  assert.match(store, /return replayPage\(response.data, response.meta, afterSeq, limit\)/)
  assert.match(view, /replayMeta.value\?\.has_more === true/)
  assert.match(view, /replayMeta.value\?\.next_after_seq/)
  assert.doesNotMatch(view, /replayEvents.value.length < replayLimit.value/)
  assert.match(view, /v-else-if="replayError"/)
  assert.match(view, /v-else-if="!replayMeta"/)
  assert.doesNotMatch(
    store,
    /currentInstallationEvents|currentDeliveryAttempts|currentInstallationDeliveries|currentInstallationWebhook/,
  )
})
test('view fences installation-scoped commits and invalidates on same-installation refresh and mutation', () => {
  for (const [from, to] of [
    ['loadInstallationWebhook', 'loadInstallationDeliveries'],
    ['loadInstallationDeliveries', 'toggleDeliveryAttempts'],
    ['toggleDeliveryAttempts', 'retryDeliveryAttempts'],
    ['loadReplayEvents', 'loadNextReplayEvents'],
    ['handleRotateWebhookSecret', 'loadBot'],
  ]) {
    const block = view.slice(view.indexOf(`const ${from} =`), view.indexOf(`const ${to} =`))
    assert.match(block, /installationRequests.begin\(/, from)
    assert.match(block, /if \(!installationRequests.current\(ticket\)\) return/, from)
  }
  assert.match(view, /watch\(scopeContext, resetInstallationContext, \{ flush: 'sync' \}\)/)
  const refresh = view.slice(
    view.indexOf('const refreshInstallations ='),
    view.indexOf('const handleConfigureInstallation ='),
  )
  assert.match(
    refresh,
    /resetInstallationContext\(\)[\s\S]*await botsStore.fetchBotDetails[\s\S]*await handleSelectWebhookInstallation\(\)/,
  )
  const save = view.slice(
    view.indexOf('const handleSaveWebhook ='),
    view.indexOf('const requestRotateWebhookSecret ='),
  )
  assert.match(save, /resetInstallationContext\(\)[\s\S]*await botsStore.updateInstallationWebhook/)
  assert.match(
    save,
    /if \(installationRequests.current\(ticket\)\) await handleSelectWebhookInstallation\(\)/,
  )
  assert.match(view, /:key="diagnosticRevision"/)
})
test('runtime adapter wired to API, saved transport state, legacy response body not displayed', () => {
  assert.match(api, /normalizeRuntimeLimits\(response.data, installationId\)/)
  assert.match(view, /:transport-active="installationWebhook \? installationWebhook.enabled/)
  assert.doesNotMatch(view, /attempt\.response_body_excerpt/)
  assert.match(view, /@click="removeUnavailableSubscription\(type\)"/)
})
