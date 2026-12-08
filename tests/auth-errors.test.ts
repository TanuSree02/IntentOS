import assert from 'node:assert/strict'
import test from 'node:test'
import { classifyAuthFailure } from '../lib/server/auth-errors'

test('distinguishes the observed confirmation delivery failure from database and transport errors', () => {
  assert.equal(classifyAuthFailure({status:500,message:'Error sending confirmation email'}).code,'auth_email_delivery')
  assert.equal(classifyAuthFailure({status:500,message:'Database error saving new user'}).code,'auth_database_error')
  assert.equal(classifyAuthFailure({status:0}).code,'auth_unavailable')
})

test('preserves rate-limit and email-confirmation guidance without leaking upstream details', () => {
  assert.equal(classifyAuthFailure({status:429,code:'over_email_send_rate_limit'}).code,'email_rate_limit')
  assert.equal(classifyAuthFailure({status:429}).code,'auth_rate_limit')
  assert.equal(classifyAuthFailure({status:400,code:'email_not_confirmed'}).code,'email_not_confirmed')
  assert.doesNotMatch(classifyAuthFailure({status:500,message:'gomail: diagnostic-user@example.invalid'}).message,/diagnostic-user/)
})
