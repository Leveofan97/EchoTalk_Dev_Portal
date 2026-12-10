import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const view = read('../src/views/DocumentationView.vue')
const demo = read('../public/example/oauth/main.go')
const rest = read('../public/openapi/bot-resource-api.yaml')
const gateway = read('../public/asyncapi/bot-gateway-asyncapi.yaml')
function example(name) {
  const start = view.indexOf(`const ${name} = ` + '`')
  assert.notEqual(start, -1)
  const content = view.slice(start).split('`')[1]
  return content
}
function jsonBody(name) { return JSON.parse(example(name).slice(example(name).indexOf('\n\n') + 2)) }

test('OAuth Quick Start uses the same redirect, PKCE challenge and granted scopes throughout', () => {
  const authorize = jsonBody('authorizeExample')
  const exchange = jsonBody('tokenRequestExample')
  const token = jsonBody('tokenResponseExample')
  const location = new URL(example('oauthStartResponseExample').match(/^Location: (.+)$/m)[1])
  assert.equal(authorize.code_challenge_method, 'S256')
  assert.equal(location.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(location.searchParams.get('code_challenge'), authorize.code_challenge)
  assert.equal(location.searchParams.get('redirect_uri'), authorize.redirect_uri)
  assert.equal(exchange.redirect_uri, authorize.redirect_uri)
  assert.equal(exchange.grant_type, 'authorization_code')
  assert.equal(exchange.code_verifier, '<ORIGINAL_VERIFIER>')
  assert.equal(exchange.client_secret, '<CLIENT_SECRET>')
  assert.ok(!location.searchParams.has('code_verifier') && !location.searchParams.has('client_secret'))
  assert.ok(!('code_verifier' in authorize) && !('client_secret' in authorize))
  assert.deepEqual(token.scope.split(' ').sort(), [...authorize.scopes].sort())
  assert.deepEqual(JSON.parse(example('botMeResponseExample')).granted_scopes.sort(), [...authorize.scopes].sort())
  assert.match(example('oauthStateGoExample'), /sha256\.Sum256\(\[\]byte\(verifier\)\)/)
})

test('Local OAuth guide and downloadable source retain server allowlist and real PKCE flow', () => {
  const local = view.split('<section id="oauth-local-test"')[1].split('<section id="first-request"')[0]
  assert.match(local, /BOT_OAUTH_LOOPBACK_BOT_IDS/)
  assert.match(local, /запрещены по умолчанию/)
  assert.match(local, /HTTPS/)
  assert.match(demo, /sha256\.Sum256\(\[\]byte\(verifier\)\)/)
  assert.match(demo, /query\.Set\("code_challenge_method", "S256"\)/)
  assert.match(demo, /query\.Set\("code_challenge", challenge\)/)
  assert.doesNotMatch(demo, /query\.Set\("(?:code_verifier|client_secret)"/)
  assert.match(demo, /"code_verifier": verifierCookie\.Value/)
  assert.match(demo, /subtle\.ConstantTimeCompare/)
  assert.match(demo, /http\.ErrUseLastResponse/)
  assert.match(demo, /MaxAge: -1/)
  assert.match(demo, /api\.Scheme != "https"/)
})

test('All six media intents in guide and canonical OpenAPI include mandatory scope ceiling', () => {
  const base = ['bot', 'voice.view', 'voice.connect']
  const intents = {
    stats_only: [], listen: ['voice.listen'], speak: ['voice.speak'],
    listen_and_speak: ['voice.listen', 'voice.speak'], video_publish: ['voice.speak'], screen_share_publish: ['voice.speak'],
  }
  const matrix = view.split('const scopeMatrix:')[1].split('const lifecycle')[0]
  const scopes = rest.split('operationId: createBotMediaSession')[1].split('parameters:')[0]
  for (const [intent, extra] of Object.entries(intents)) {
    const expected = [...base, ...extra]
    const row = matrix.match(new RegExp(`intent: '${intent}',\\s*scopes: \\[([^\\]]+)\\]`))
    assert.ok(row, intent)
    assert.deepEqual([...row[1].matchAll(/'([^']+)'/g)].map(m=>m[1]), expected)
    const yamlRow = scopes.match(new RegExp(`^          ${intent}:\\n((?:            - [^\\n]+\\n)+)`, 'm'))
    assert.ok(yamlRow, intent)
    assert.deepEqual([...yamlRow[1].matchAll(/- (\S+)/g)].map(m=>m[1]), expected)
  }
  assert.match(view, /effective RBAC: room\.view/)
  assert.match(rest, /Effective RBAC must allow room\.view/)
  assert.match(rest, /runtime-enabled, unblocked installation/)
  assert.match(view, /<code>terminating<\/code>/)
  assert.match(view, /JWT может кратковременно пройти handshake/)
})

test('Public documentation includes both bundled YAML files and current Gateway replay boundary', () => {
  assert.match(view, /'\/openapi\/bot-resource-api\.yaml'/)
  assert.match(view, /'\/asyncapi\/bot-gateway-asyncapi\.yaml'/)
  assert.match(rest, /^openapi: 3\.0\.3\n/)
  assert.match(gateway, /^asyncapi: 3\.1\.0\n/)
  for (const spec of [rest,gateway]) {
    assert.match(spec, /single-use/)
    assert.match(spec, /Origin/)
    assert.match(spec, /meta\.next_after_seq/)
    assert.match(spec, /meta\.has_more/)
  }
  assert.match(gateway, /resumeReplayBatchLimit: 500/)
  assert.match(rest.split('operationId: listBotRuntimeEvents')[1].split('\n  /')[0], /event_access_denied/)
})
