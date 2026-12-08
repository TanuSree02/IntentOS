import assert from 'node:assert/strict'
import test from 'node:test'
import { fitsPasswordLimit } from '../lib/password-policy'

test('new passwords enforce the Supabase byte limit for ASCII and Unicode', () => {
  assert.equal(fitsPasswordLimit('a'.repeat(72)), true)
  assert.equal(fitsPasswordLimit('a'.repeat(73)), false)
  assert.equal(fitsPasswordLimit('🙂'.repeat(18)), true)
  assert.equal(fitsPasswordLimit('🙂'.repeat(18) + 'a'), false)
})
