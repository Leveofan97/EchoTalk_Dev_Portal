import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { isSafeBotOAuthURL, parseOAuthStartRequest, validateOAuthCallback } from '../src/utils/botOAuthFlow.ts'

const state = 'e4A_H2cXqNwghB9WQp17iz7N_bfF4m3e'
const redirectUri = 'https://bot.example.com/oauth/callback?tenant=22'
const challenge = createHash('sha256').update('a'.repeat(43)).digest('base64url')
const expected = { state, redirectUri, codeChallenge: challenge, codeChallengeMethod: 'S256' }
const parse = (s, uri) => parseOAuthStartRequest(s, uri, challenge, 'S256')

test('start request must contain valid bot-initiated state and safe HTTPS callback', () => {
  assert.deepEqual(parse(state, redirectUri), expected)
  for (const uri of ['javascript:alert(1)', 'http://example.com/cb', 'https://user:pass@example.com', 'https://bot.example.com/cb#secret']) {
    assert.equal(isSafeBotOAuthURL(uri), false)
    assert.equal(parse(state, uri), null)
  }
  assert.equal(parse('short', redirectUri), null)
  assert.equal(parse([state], redirectUri), null)
  assert.equal(isSafeBotOAuthURL('http://localhost:3000/oauth/start'), true)
  assert.equal(parseOAuthStartRequest(state, redirectUri), null)
  assert.equal(parseOAuthStartRequest(state, redirectUri, challenge, 'plain'), null)
  assert.equal(parseOAuthStartRequest(state, redirectUri, challenge.slice(0, -1) + 'B', 'S256'), null)
})

test('server callback is verified against the original client-side request', () => {
  const result = { code:'abc+&x', state, redirect_uri: redirectUri,
    redirect_to:`https://bot.example.com/oauth/callback?tenant=22&code=abc%2B%26x&state=${state}` }
  assert.equal(validateOAuthCallback(result, expected), new URL(result.redirect_to).toString())
  assert.throws(() => validateOAuthCallback({...result,state:'wrong'}, expected))
  assert.throws(() => validateOAuthCallback({...result,redirect_to:'https://evil.example/oauth/callback?code=abc%2B%26x&state='+state}, expected))
  assert.throws(() => validateOAuthCallback({...result,redirect_to:result.redirect_to+'&state=duplicated'}, expected))
  assert.throws(() => validateOAuthCallback({...result,redirect_to:result.redirect_to+'&extra=evil'}, expected))
})
