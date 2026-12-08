import assert from 'node:assert/strict'
import test from 'node:test'
import { HttpError } from '../lib/server/supabase'
import { withActionRetry } from '../lib/server/retry'

test('retries a transient failure at most once with the same operation',async()=>{
  let attempts=0
  let retries=0
  const result=await withActionRetry(async()=>{
    if (++attempts===1) throw new HttpError(503,'temporary failure')
    return 'verified result'
  },{deadline:Date.now()+1000,eligible:true,onRetry:()=>{retries++},delayMs:0})
  assert.equal(result,'verified result')
  assert.equal(attempts,2)
  assert.equal(retries,1)
})

test('does not retry permission errors, unsafe actions, or abandoned execution budgets',async()=>{
  for (const [status,eligible,remaining] of [[403,true,1000],[503,false,1000],[504,true,-1000]] as const) {
    let attempts=0
    await assert.rejects(withActionRetry(async()=>{
      attempts++
      throw new HttpError(status,'operation failed')
    },{deadline:Date.now()+remaining,eligible,onRetry:()=>assert.fail('Unexpected retry'),delayMs:0}))
    assert.equal(attempts,1)
  }
})
