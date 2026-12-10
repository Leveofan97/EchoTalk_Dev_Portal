import test from 'node:test'
import assert from 'node:assert/strict'
import { createHttpClient } from '../src/api/httpClient.ts'
import { isSafeReadmeLink, isSafeReadmeImage } from '../src/utils/botReadme.ts'

test('portal refuses remote plaintext before sending credentials', async () => {
  for (const baseUrl of ['http://example.invalid', 'http://127.0.0.1.example.invalid', 'ftp://example.invalid']) {
    let calls = 0
    const api = createHttpClient({baseUrl, getUserToken: () => 'fixture', fetcher: async () => { calls++; throw Error('unexpected fetch') }})
    assert.equal((await api('/dev/bots')).code, 'invalid_api_config')
    assert.equal(calls, 0)
  }
})

test('portal accepts HTTPS and local staging without cookies or redirects', async () => {
  for (const baseUrl of ['https://jiechotalk.ru:8443', 'http://127.0.0.1:18443', 'http://localhost:18443', 'http://[::1]:18443']) {
    let calls = 0
    const api = createHttpClient({baseUrl, getUserToken: () => 'fixture', fetcher: async (url, opts) => {
      calls++; assert.equal(new URL(url).origin, new URL(baseUrl).origin)
      assert.equal(opts.headers.get('Authorization'), 'fixture')
      assert.equal(opts.credentials, 'omit'); assert.equal(opts.redirect, 'error'); assert.equal(opts.cache, 'no-store')
      return new Response('[]', {status:200})
    }})
    assert.equal((await api('/dev/bots')).status, 200); assert.equal(calls, 1)
  }
})

test('README keeps safe links and images but rejects executable and ambiguous schemes', () => {
  for (const url of ['javascript:alert(1)', 'data:text/html,test', '//evil.invalid/a', 'https://user:pass@evil.invalid/a', 'https://evil.invalid/\\x', ' https://evil.invalid']) {
    assert.equal(isSafeReadmeLink(url), false); assert.equal(isSafeReadmeImage(url), false)
  }
  for (const url of ['https://example.invalid/a','/images/a.png']) {
    assert.equal(isSafeReadmeLink(url), true); assert.equal(isSafeReadmeImage(url), true)
  }
  assert.equal(isSafeReadmeImage('http://example.invalid/a.png'), false)
  assert.equal(isSafeReadmeLink('mailto:test@example.invalid'), true)
})
