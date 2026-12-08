import assert from 'node:assert/strict'
import test from 'node:test'
import { clarify, filters, interpretationSchema, plan, type Goal } from '../lib/server/planner'
import { interpret } from '../lib/server/gemini'

const dateRange = {from:'2026-11-01',through:'2026-11-30'}
test('shares a payment retrieval across multiple compatible objectives',()=>{
  const objectives:Goal[]=[{goal:'payment_failures',...dateRange},{goal:'sales_report',...dateRange},{goal:'sales',...dateRange}]
  const result=plan(objectives)
  const read=result.steps.filter((node)=>node.action==='payment_rows')
  assert.equal(read.length,1)
  assert.equal(result.steps.length,4)
  assert.equal(result.cost,9)
  assert.ok(result.steps.filter((node)=>node.action!=='payment_rows').every((node)=>node.dependencies[0]===read[0].id))
})
test('selects a narrower query when there is no sharing benefit',()=>{
  const result=plan([{goal:'payment_failures',...dateRange}])
  assert.equal(result.steps[0].input.status,'failed')
  assert.equal(filters(result.steps[0].input).to,'2026-12-01T00:00:00.000Z')
})
test('deduplicates identical inventory checks and preserves independent order branch',()=>{
  const result=plan([{goal:'inventory',lowStock:true},{goal:'restock'},{goal:'orders',status:'pending'},{goal:'inventory',lowStock:true}])
  assert.equal(result.steps.length,3)
  assert.equal(result.steps.filter((s)=>s.dependencies.length===0).length,2)
  assert.equal(result.steps.find((node)=>node.action==='restock')?.dependencies[0],result.steps.find((node)=>node.action==='stock_rows')?.id)
})
test('asks before an incomplete or conflicting write',()=>{
  assert.match(clarify({summary:'Update order',objectives:[{goal:'update_order',status:'shipped'}]}) ?? '',/order ID/)
  assert.match(clarify({summary:'Update order',objectives:[{goal:'update_order',id:'ID1',status:'shipped'},{goal:'update_order',id:'ID1',status:'cancelled'}]}) ?? '',/conflicting/)
})
test('rejects unknown goals, extra model fields, and invalid dates',()=>{
  assert.equal(interpretationSchema.safeParse({summary:'Test',objectives:[{goal:'raw_sql'}]}).success,false)
  assert.equal(interpretationSchema.safeParse({summary:'Test',objectives:[{goal:'orders',query:'unsafe'}]}).success,false)
  assert.equal(interpretationSchema.safeParse({summary:'Test',objectives:[{goal:'sales',from:'yesterday'}]}).success,false)
})
test('validates Gemini responses, forwards contextual clarification and handles rate limits',async()=>{
  const saved=process.env.GEMINI_API_KEY
  process.env.GEMINI_API_KEY='isolated-test-key'
  try {
    const fetcher:typeof fetch=async (_url,init)=>{
      const data=JSON.parse(String(init?.body))
      const input=JSON.parse(data.contents[0].parts[0].text)
      assert.equal(input.context.answer,'November')
      assert.ok(data.generationConfig.responseJsonSchema)
      return Response.json({candidates:[{content:{parts:[{text:JSON.stringify({summary:'Sales report for November',objectives:[{goal:'sales_report',...dateRange}]})}]}}]})
    }
    const result=await interpret('Prepare a sales report',{answer:'November'},fetcher)
    assert.equal(result.objectives[0].goal,'sales_report')
    await assert.rejects(interpret('Orders',undefined,async()=>new Response(null,{status:429})),/quota/)
    await assert.rejects(interpret('Orders',undefined,async()=>new Response(null,{status:503})),/temporarily unavailable/)
    await assert.rejects(interpret('Orders',undefined,async()=>new Response(null,{status:404})),/configured Gemini model/)
    await assert.rejects(interpret('Orders',undefined,async()=>Response.json({candidates:[]})),/invalid intent/)
  } finally {
    if (saved===undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY=saved
  }
})
