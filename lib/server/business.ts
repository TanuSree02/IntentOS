import { PDFDocument, StandardFonts } from 'pdf-lib'
import { z } from 'zod'
import type { Analytics, AuditLog, Customer, ExecutionEvent, InventoryItem, Order, Product, Report, Task, Transaction, WorkflowStatus } from '@/lib/services'
import { dbError, HttpError, permitted, type Actor } from './supabase'

export const identifier = z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9_-]+$/)
export const orderStatus = z.enum(['pending', 'processing', 'shipped', 'delivered', 'cancelled'])
export const taskStatus = z.enum(['todo', 'in_progress', 'completed'])
export const reportFormat = z.enum(['pdf', 'csv'])
type Query = PromiseLike<{ data: unknown; error: { code?: string } | null }>
export async function rows<T>(query: Query): Promise<T> {
  const { data, error } = await query
  dbError(error)
  return data as T
}

type OrderRow = { id: string; customer_id: string; amount: number; payment_status: string; status: string; created_at: string; order_items?: { products: { name: string } | null }[] }
type CustomerRow = { id: string; name: string; email: string; status: string; created_at: string; orders?: { amount: number; payment_status: string }[] }
type TransactionRow = { id: string; order_id: string; amount: number; method: string; status: string; failure_reason: string | null; created_at: string; orders: { customer_id: string } }
type StockRow = { id: string; available: number; minimum: number; updated_at: string; products: { name: string; sku: string; category: string; unit_price: number } }
type TaskRow = { id: string; title: string; description: string; priority: Task['priority']; status: Task['status']; assignee_id?: string; due_at?: string; source: Task['source']; workflow_id?: string }
export type ReportRow = { id: string; title: string; created_at: string; format: Report['format']; status: Report['status']; snapshot: { summary: string; rows: ReportCells[] } }
type ReportCells = Record<string, string>
export type EventRow = { id: string; workflow_id: string; step_id?: string; timestamp: string; status: WorkflowStatus; message: string }
type AuditRow = { id: string; timestamp: string; user_id: string; workflow_id?: string; action: string; category: string; permission: AuditLog['permission']; status: WorkflowStatus; before_state?: unknown; after_state?: unknown; error?: string; verification?: string }

export const eventView = (r: EventRow): ExecutionEvent => ({ id:r.id, workflowId:r.workflow_id, stepId:r.step_id, timestamp:r.timestamp, status:r.status, message:r.message })
export const orderView = (r: OrderRow): Order => ({ id:r.id, customerId:r.customer_id, productNames:r.order_items?.flatMap(({ products }) => products ? [products.name] : []) ?? [], amount:r.amount, paymentStatus:r.payment_status, status:r.status, createdAt:r.created_at })
const transactionView = (r: TransactionRow): Transaction => ({ id:r.id, orderId:r.order_id, customerId:r.orders.customer_id, amount:r.amount, method:r.method, status:r.status, failureReason:r.failure_reason ?? undefined, createdAt:r.created_at })
const customerView = (r: CustomerRow): Customer => ({ id:r.id, name:r.name, email:r.email, status:r.status, createdAt:r.created_at, orderCount:r.orders?.length ?? 0, totalSpend:(r.orders ?? []).filter((o) => o.payment_status === 'paid').reduce((sum,o) => sum+o.amount,0) })
const stockView = (r: StockRow): InventoryItem => ({ id:r.id, name:r.products.name, sku:r.products.sku, category:r.products.category, available:r.available, minimum:r.minimum, unitPrice:r.products.unit_price, updatedAt:r.updated_at })
export const taskView = (r: TaskRow): Task => ({ id:r.id, title:r.title, description:r.description, priority:r.priority, status:r.status, assigneeId:r.assignee_id, dueAt:r.due_at, source:r.source, workflowId:r.workflow_id })
export const reportView = (r: ReportRow): Report => ({ id:r.id, title:r.title, createdAt:r.created_at, format:r.format, status:r.status })
const auditView = (r: AuditRow): AuditLog => ({ id:r.id, timestamp:r.timestamp, userId:r.user_id, workflowId:r.workflow_id, action:r.action, category:r.category, permission:r.permission, status:r.status, before:r.before_state, after:r.after_state, error:r.error, verification:r.verification })

export type Filter = { id?: string; customerId?: string; status?: string; from?: string; to?: string; category?: string; query?: string; lowStock?: boolean }
type Paging = { offset: number; limit: number; ascending: boolean }
const MAX_ROWS = 10000
async function collect<T>(page: (from:number,to:number) => Query, paging?: Paging) {
  if (paging) return rows<T[]>(page(paging.offset,paging.offset+paging.limit-1))
  const output: T[] = []
  for (let offset = 0; offset <= MAX_ROWS; offset += 500) {
    const batch = await rows<T[]>(page(offset,offset+499))
    output.push(...batch)
    if (output.length > MAX_ROWS) throw new HttpError(422, 'Too many records. Narrow the filters or request a paginated result.')
    if (batch.length < 500) return output
  }
  return output
}

export async function orders(actor: Actor, filter: Filter = {}, paging?: Paging) {
  let q = actor.reader.from('orders').select('*,order_items(products(name))').eq('workspace_id',actor.workspaceId).order('created_at', { ascending:paging?.ascending ?? false }).order('id')
  if (filter.id) q = q.eq('id',filter.id)
  if (filter.customerId) q = q.eq('customer_id',filter.customerId)
  if (filter.status) q = q.eq('status',filter.status)
  if (filter.from) q = q.gte('created_at',filter.from)
  if (filter.to) q = q.lt('created_at',filter.to)
  const data = await collect<OrderRow>((a,b) => q.range(a,b),paging)
  return data.map(orderView)
}

export async function transactions(actor: Actor, filter: Filter = {}, paging?: Paging) {
  let q = actor.reader.from('transactions').select('*,orders!inner(customer_id)').eq('workspace_id',actor.workspaceId).order('created_at', { ascending:paging?.ascending ?? false }).order('id')
  if (filter.id) q = q.eq('id',filter.id)
  if (filter.customerId) q = q.eq('orders.customer_id',filter.customerId)
  if (filter.status) q = q.eq('status',filter.status)
  if (filter.from) q = q.gte('created_at',filter.from)
  if (filter.to) q = q.lt('created_at',filter.to)
  return (await collect<TransactionRow>((a,b) => q.range(a,b),paging)).map(transactionView)
}

export async function customers(actor: Actor, filter: Filter = {}, paging?: Paging) {
  let q = actor.reader.from('customers').select('*,orders(amount,payment_status)').eq('workspace_id',actor.workspaceId).order('created_at', { ascending:paging?.ascending ?? false }).order('id')
  if (filter.id) q = q.eq('id',filter.id)
  if (filter.status) q = q.eq('status',filter.status)
  if (filter.query) q = q.ilike('name',`%${filter.query.replace(/[\\%_]/g,'\\$&')}%`)
  return (await collect<CustomerRow>((a,b) => q.range(a,b),paging)).map(customerView)
}

export async function inventory(actor: Actor, filter: Filter = {}, paging?: Paging) {
  let q = actor.reader.from('inventory').select('*,products!inner(name,sku,category,unit_price)').eq('workspace_id',actor.workspaceId).order('id',{ascending:paging?.ascending ?? true})
  if (filter.id) q = q.eq('id',filter.id)
  if (filter.category) q = q.eq('products.category',filter.category)
  const data = (await collect<StockRow>((a,b) => q.range(a,b),filter.lowStock ? undefined : paging)).map(stockView)
  const filtered = filter.lowStock ? data.filter((r) => r.available < r.minimum) : data
  return filter.lowStock && paging ? filtered.slice(paging.offset,paging.offset+paging.limit) : filtered
}

function taskQuery(actor: Actor) {
  let q = actor.reader.from('tasks').select('*').eq('workspace_id',actor.workspaceId).order('created_at',{ascending:false}).order('id')
  if (actor.profile.role === 'employee') q = q.or(`user_id.eq.${actor.profile.id},assignee_id.eq.${actor.profile.id}`)
  return q
}

type Mutation = 'new_task' | 'restock' | 'order_status' | 'task_status' | 'report'
export async function mutate<T>(actor: Actor, operation: Mutation, payload: object, key: string,
  run?: { id: string; lease: string; stepId: string; approval: boolean }) {
  return rows<T>(actor.db.rpc('intentos_mutate', {
    actor:actor.profile.id, request_key:key, operation, payload, run_key:run?.id ?? null,
    lease:run?.lease ?? null, step_key:run?.stepId ?? null, needs_approval:run?.approval ?? false,
  }))
}

export function restockPayload(item: InventoryItem) {
  return { id:item.id,title:`Restock ${item.name}`,description:`${item.sku}: ${item.available} available, minimum ${item.minimum}.`,priority:'high' }
}

export function since(days: number) {
  const date = new Date()
  date.setUTCDate(date.getUTCDate()-days+1)
  date.setUTCHours(0,0,0,0)
  return date.toISOString()
}

export async function salesSnapshot(actor: Actor, from: string, to?: string, source?: TransactionRow[] | Transaction[]) {
  const payments = source ?? await transactions(actor,{from,to,status:'completed'})
  const total = payments.reduce((sum,payment) => sum+Math.round(payment.amount*100),0)/100
  return { summary:`${payments.length} completed payments · USD ${total.toFixed(2)} gross collected`,
    rows: payments.map((payment) => ({ transaction:payment.id, order:'orderId' in payment ? payment.orderId : payment.order_id, amount:payment.amount.toFixed(2) })) }
}

export async function createReport(actor: Actor, format: Report['format'], from: string, to: string | undefined, key: string,
  run?: Parameters<typeof mutate>[4]) {
  const snapshot = await salesSnapshot(actor,from,to)
  const payload = { title:`Sales report · ${from.slice(0,10)}${to ? ` to ${to.slice(0,10)} (exclusive)` : ''}`,format,snapshot }
  return reportView(await mutate<ReportRow>(actor,'report',payload,key,run))
}

function csvCell(value: string) {
  return '"' + (/^[\s]*[=+\-@\t\r\n]/.test(value) ? "'" : '') + value.replaceAll('"','""') + '"'
}

export async function exportReport(report: ReportRow, format: Report['format']) {
  const fields = [...new Set(report.snapshot.rows.flatMap(Object.keys))]
  const header = { 'Content-Disposition': `attachment; filename="report-${report.id}.${format}"`, 'Cache-Control': 'private, no-store' }
  if (format === 'csv') {
    const lines = fields.length ? [fields.map(csvCell).join(','), ...report.snapshot.rows.map((row) => fields.map((key) => csvCell(row[key] ?? '')).join(','))] :
      ['"summary"', csvCell(report.snapshot.summary)]
    return new Response(lines.join('\r\n')+'\r\n',{ headers:{ ...header,'Content-Type':'text/csv; charset=utf-8' } })
  }
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  let page = pdf.addPage([595,842])
  let y = 800
  function line(text: string, size = 10) {
    if (y < 45) { page=pdf.addPage([595,842]); y=800 }
    page.drawText(text.normalize('NFKD').replace(/[^\x20-\x7E]/g,' ').slice(0,105),{ x:40,y,size,font,maxWidth:515 })
    y -= size+8
  }
  line(report.title,16)
  line(report.snapshot.summary)
  if (fields.length) line(fields.join('  |  '),12)
  for (const row of report.snapshot.rows) line(fields.map((key) => row[key]).join('  |  '))
  return new Response(new Uint8Array(await pdf.save()),{ headers:{ ...header,'Content-Type':'application/pdf' } })
}

export async function analytics(actor: Actor, days: number): Promise<Analytics> {
  const from = since(days)
  const [orderRows, payments, tasks, stock, runRows, clicks] = await Promise.all([
    orders(actor,{from}),transactions(actor,{from}),collect<TaskRow>((a,b) => taskQuery(actor).range(a,b)),inventory(actor,{lowStock:true}),
    collect<{status:string;started_at:string|null;completed_at:string|null;state:{recoveries?:number}}>((a,b) => actor.db.from('workflows').select('status,started_at,completed_at,state').eq('workspace_id',actor.workspaceId).eq('user_id',actor.profile.id).gte('created_at',from).order('id').range(a,b)),
    collect<{mode:string;created_at:string}>((a,b) => actor.db.from('interaction_events').select('mode,created_at').eq('workspace_id',actor.workspaceId).eq('user_id',actor.profile.id).gte('created_at',from).order('id').range(a,b)),
  ])
  const byDate = new Map<string,{revenue:number;failures:number;manual:number;intent:number}>()
  for (let i = 0; i < days; i++) {
    const day = new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10)
    byDate.set(day,{revenue:0,failures:0,manual:0,intent:0})
  }
  for (const payment of payments) {
    const day = byDate.get(payment.createdAt.slice(0,10))
    if (day && payment.status==='completed') day.revenue+=Math.round(payment.amount*100)
    if (day && payment.status==='failed') day.failures++
  }
  for (const click of clicks) {
    const day = byDate.get(click.created_at.slice(0,10))
    if (day && click.mode==='manual') day.manual++
    if (day && click.mode==='intent') day.intent++
  }
  const metrics = [...byDate]
  const finished = runRows.filter((r) => r.started_at && r.completed_at)
  const succeeded = finished.filter((r) => r.status==='completed')
  const pending = await actor.reader.from('orders').select('id',{count:'exact',head:true}).eq('workspace_id',actor.workspaceId).eq('status','pending')
  dbError(pending.error)
  const today = new Date().toISOString().slice(0,10)
  return {
    revenue:metrics.reduce((sum,[,day]) => sum+day.revenue,0)/100, orders:orderRows.length,pendingOrders:pending.count ?? 0,
    pendingTasks:tasks.filter((t) => t.status!=='completed').length,lowStock:stock.length,executions:runRows.filter((r) => r.started_at).length,
    failedExecutions:finished.filter((r) => r.status==='failed').length,successRate:finished.length ? Math.round(succeeded.length/finished.length*1000)/10 : null,
    averageDurationMs:finished.length ? Math.round(finished.reduce((sum,r) => sum+Date.parse(r.completed_at!)-Date.parse(r.started_at!),0)/finished.length) : null,
    recoveredExecutions:succeeded.filter((r) => (r.state.recoveries ?? 0)>0).length,
    recoveryRate: (() => {
      const retried=finished.filter((r) => (r.state.recoveries ?? 0)>0)
      return retried.length ? Math.round(retried.filter((r)=>r.status==='completed').length/retried.length*1000)/10 : null
    })(),
    blockedExecutions:runRows.filter((r) => r.status==='blocked').length,
    revenueTrend:metrics.map(([label,day]) => ({label,value:day.revenue/100})),
    paymentFailures:metrics.map(([label,day]) => ({label,value:day.failures})),
    stockTrend:[{label:today,value:stock.length}],
    efficiency:clicks.length ? metrics.map(([label,day]) => ({label,value:day.manual,comparison:day.intent})) : [],
  }
}

const filterParams = z.object({
  id:identifier.optional(), customerId:identifier.optional(), status:z.string().regex(/^[a-z_]{1,30}$/).optional(),
  from:z.iso.datetime({offset:true}).optional(),to:z.iso.datetime({offset:true}).optional(),
  category:z.string().max(100).optional(),query:z.string().max(120).optional(),lowStock:z.stringbool().optional(),
  offset:z.coerce.number().int().min(0).max(MAX_ROWS).default(0),limit:z.coerce.number().int().min(1).max(100).optional(),
  sort:z.enum(['asc','desc']).default('desc'),
})

export async function businessRequest(actor: Actor, path: string[], method: string, body: unknown, url: URL, key: string) {
  const [area,id,action] = path
  if (path.length>3) throw new HttpError(404,'Endpoint not found.')
  await permitted(actor,area==='audit' ? 'view_audit' : 'read_business')
  const actorId = actor.profile.id
  if (method==='GET') {
    const {limit,offset,sort,...filter}=filterParams.parse(Object.fromEntries(url.searchParams))
    if (filter.from && filter.to && Date.parse(filter.from)>=Date.parse(filter.to)) throw new HttpError(400,'Invalid date range.')
    const paging=limit ? {limit,offset,ascending:sort==='asc'} : undefined
    if (area==='orders' && !id) return orders(actor,filter,paging)
    if (area==='transactions' && !id) return transactions(actor,filter,paging)
    if (area==='inventory' && !id) return inventory(actor,filter,paging)
    if (area==='products' && !id) {
      let q=actor.reader.from('products').select('id,sku,name,category,unit_price').eq('workspace_id',actor.workspaceId).order('id',{ascending:paging?.ascending ?? true})
      if (filter.id) q=q.eq('id',filter.id)
      if (filter.category) q=q.eq('category',filter.category)
      const data=await collect<Omit<Product,'unitPrice'> & {unit_price:number}>((a,b)=>q.range(a,b),paging)
      return data.map(({unit_price,...product}):Product=>({...product,unitPrice:unit_price}))
    }
    if (area==='customers' && !id) return customers(actor,filter,paging)
    if (area==='customers' && action==='activity') {
      identifier.parse(id)
      const customer = await rows<{ id:string } | null>(actor.reader.from('customers').select('id').eq('workspace_id',actor.workspaceId).eq('id',id).maybeSingle())
      if (!customer) throw new HttpError(404,'Customer not found.')
      const [orderList,payments]=await Promise.all([orders(actor,{customerId:id}),transactions(actor,{customerId:id})])
      return {orders:orderList,transactions:payments}
    }
    if (area==='tasks' && !id) {
      let q=taskQuery(actor)
      if (filter.status) q=q.eq('status',taskStatus.parse(filter.status))
      return (await collect<TaskRow>((a,b)=>q.range(a,b),paging)).map(taskView)
    }
    if (area==='reports' && !id) return (await collect<ReportRow>((a,b)=>actor.db.from('reports').select('id,title,created_at,status,format').eq('workspace_id',actor.workspaceId).eq('user_id',actorId).order('created_at',{ascending:false}).order('id').range(a,b),paging)).map(reportView)
    if (area==='reports' && id && (action==='preview' || action==='export')) {
      const report=await rows<ReportRow>(actor.db.from('reports').select('*').eq('workspace_id',actor.workspaceId).eq('id',identifier.parse(id)).eq('user_id',actorId).single())
      if (action==='preview') return {title:report.title,...report.snapshot}
      return exportReport(report,reportFormat.parse(url.searchParams.get('format') ?? report.format))
    }
    if (area==='audit' && !id) {
      let q=actor.reader.from('audit_logs').select('*').eq('workspace_id',actor.workspaceId).order('timestamp',{ascending:false}).order('id')
      if (filter.status) q=q.eq('status',filter.status)
      if (filter.from) q=q.gte('timestamp',filter.from)
      if (filter.to) q=q.lt('timestamp',filter.to)
      return (await collect<AuditRow>((a,b)=>q.range(a,b),paging)).map(auditView)
    }
    if (area==='activity' && !id) return (await rows<EventRow[]>(actor.db.from('execution_events').select('*').eq('workspace_id',actor.workspaceId).eq('user_id',actorId).order('timestamp',{ascending:false}).limit(30))).map(eventView)
    if (area==='notifications' && !id) {
      if (!actor.profile.notifications) return []
      const events=await rows<EventRow[]>(actor.db.from('execution_events').select('*').eq('workspace_id',actor.workspaceId).eq('user_id',actorId).in('status',['awaiting_approval','failed','completed','blocked']).order('timestamp',{ascending:false}).limit(20))
      return events.map((event)=>({id:event.id,title:event.status.replaceAll('_',' '),message:event.message}))
    }
    if (area==='analytics' && !id) return analytics(actor,z.coerce.number().int().min(1).max(90).parse(url.searchParams.get('days') ?? '30'))
  }
  if (method==='PATCH' && id && !action && area==='orders') {
    await permitted(actor,'update_orders')
    const {status,previousStatus}=z.object({status:orderStatus,previousStatus:orderStatus}).parse(body)
    await mutate<OrderRow>(actor,'order_status',{id:identifier.parse(id),status,previousStatus},key)
    return (await orders(actor,{id}))[0]
  }
  if (method==='POST' && id && area==='inventory' && action==='restock') {
    await permitted(actor,'write_tasks')
    const [item]=await inventory(actor,{id:identifier.parse(id)})
    if (!item) throw new HttpError(404,'Inventory item not found.')
    return taskView(await mutate<TaskRow>(actor,'restock',restockPayload(item),key))
  }
  if (method==='POST' && area==='tasks' && !id) {
    await permitted(actor,'write_tasks')
    const payload=z.object({title:z.string().trim().min(1).max(200),description:z.string().max(3000).default(''),priority:z.enum(['low','medium','high']),status:taskStatus,dueAt:z.iso.date().optional(),assigneeId:z.uuid().optional()}).parse(body)
    if (payload.assigneeId && payload.assigneeId!==actorId) await permitted(actor,'approve_changes')
    return taskView(await mutate<TaskRow>(actor,'new_task',payload,key))
  }
  if (method==='PATCH' && id && area==='tasks' && !action) {
    await permitted(actor,'write_tasks')
    const {status}=z.object({status:taskStatus}).parse(body)
    return taskView(await mutate<TaskRow>(actor,'task_status',{id:identifier.parse(id),status},key))
  }
  if (method==='POST' && area==='reports' && !id) {
    await permitted(actor,'create_reports')
    const {period,format}=z.object({period:z.enum(['7','30','90']),format:reportFormat}).parse(body)
    return createReport(actor,format,since(Number(period)),undefined,key)
  }
  throw new HttpError(404,'Business endpoint not found.')
}
