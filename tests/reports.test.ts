import assert from 'node:assert/strict'
import test from 'node:test'
import { PDFDocument } from 'pdf-lib'
import { exportReport, salesSnapshot, type ReportRow } from '../lib/server/business'
import type { Actor } from '../lib/server/supabase'

const record:ReportRow={
  id:'report-test', title:'November sales', created_at:'2026-12-01T00:00:00.000Z', format:'pdf', status:'ready',
  snapshot:{summary:'1 completed payment',rows:[{transaction:'=SUM(1,2)',amount:'25.05',reference:'A "quoted" value'}]},
}

test('exports a downloadable, readable PDF',async()=>{
  const response=await exportReport(record,'pdf')
  assert.equal(response.headers.get('content-type'),'application/pdf')
  const document=await PDFDocument.load(await response.arrayBuffer())
  assert.equal(document.getPageCount(),1)
})
test('exports escaped CSV with spreadsheet formula protection',async()=>{
  const response=await exportReport(record,'csv')
  assert.match(await response.text(),/"'=SUM\(1,2\)","25.05","A ""quoted"" value"/)
})
test('sales totals sum the actual amounts supplied in integer cents',async()=>{
  const snapshot=await salesSnapshot({} as Actor,'2026-11-01',undefined,[
    {id:'t1',orderId:'o1',amount:0.1,createdAt:'',customerId:'',method:'',status:'completed'},
    {id:'t2',orderId:'o2',amount:0.2,createdAt:'',customerId:'',method:'',status:'completed'},
  ])
  assert.match(snapshot.summary,/USD 0\.30/)
  assert.equal(snapshot.rows.length,2)
})
