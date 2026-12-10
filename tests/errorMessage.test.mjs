import { test } from 'node:test'
import assert from 'node:assert/strict'
import { errorMessage } from '../src/utils/errorMessage.ts'

test('typed Error retains message and empty Error uses fallback', () => {
  assert.equal(errorMessage(new Error('permission denied'), 'fallback'), 'permission denied')
  assert.equal(errorMessage(new Error('   '), 'fallback'), 'fallback')
})
test('unknown throws use safe fallback without coercion or property access', () => {
  for (const value of [
    null,
    undefined,
    7,
    'secret',
    { message: 'secret' },
    {
      get message() {
        throw new Error('must not read')
      },
    },
  ]) {
    assert.equal(errorMessage(value, 'fallback'), 'fallback')
  }
})
