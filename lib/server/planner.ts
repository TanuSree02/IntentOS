import { z } from 'zod'

export const goals = ['payments','payment_failures','sales','sales_report','orders','inventory','restock','customers','update_order'] as const
export const goalSchema = z.object({
  goal:z.enum(goals),
  id:z.string().regex(/^[\w-]{1,120}$/).optional(),
  customerId:z.string().regex(/^[\w-]{1,120}$/).optional(),
  from:z.iso.date().optional(),
  through:z.iso.date().optional(),
  status:z.enum(['pending','processing','shipped','delivered','cancelled','completed','failed','refunded','active','inactive']).optional(),
  category:z.string().trim().min(1).max(100).optional(),
  name:z.string().trim().min(1).max(120).optional(),
  lowStock:z.boolean().optional(),
  format:z.enum(['pdf','csv']).optional(),
}).strict()
export const interpretationSchema = z.object({
  summary:z.string().min(1).max(350),
  objectives:z.array(goalSchema).max(6),
  question:z.string().min(1).max(350).optional(),
}).strict()
export type Goal = z.infer<typeof goalSchema>
export type Interpretation = z.infer<typeof interpretationSchema>
export const actions = ['payment_rows','payment_analysis','sales_summary','sales_report','order_rows','stock_rows','restock','customer_rows','update_order'] as const
export type Action = typeof actions[number]
export type PlanNode = { id:string; action:Action; input:Goal; dependencies:string[] }

type Definition = { title:string; permission:string; cost:number; retry:boolean; writes:boolean; verification:string; precondition:string; stateChange:string }
export const registry: Record<Action,Definition> = {
  payment_rows:{title:'Retrieve payments',permission:'read_business',cost:4,retry:true,writes:false,verification:'Query completed',precondition:'Valid payment filters',stateChange:'None'},
  payment_analysis:{title:'Analyze payment failures',permission:'read_business',cost:1,retry:true,writes:false,verification:'Failure records grouped by reason',precondition:'Payment records available',stateChange:'None'},
  sales_summary:{title:'Calculate sales totals',permission:'read_business',cost:1,retry:true,writes:false,verification:'Completed payments aggregated in cents',precondition:'Payment records and date range available',stateChange:'None'},
  sales_report:{title:'Generate sales report',permission:'create_reports',cost:3,retry:true,writes:true,verification:'Persisted report snapshot re-read in the write transaction',precondition:'Sales payment records available',stateChange:'Insert an owned report snapshot'},
  order_rows:{title:'Retrieve orders',permission:'read_business',cost:3,retry:true,writes:false,verification:'Order query completed',precondition:'Valid order filters',stateChange:'None'},
  stock_rows:{title:'Check inventory levels',permission:'read_business',cost:3,retry:true,writes:false,verification:'Stock compared against stored thresholds',precondition:'Valid product filters',stateChange:'None'},
  restock:{title:'Create restocking tasks',permission:'write_tasks',cost:4,retry:true,writes:true,verification:'Open restocking tasks re-read in the write transaction',precondition:'Products still below minimum stock',stateChange:'Create one open task per low-stock product'},
  customer_rows:{title:'Analyze customers',permission:'read_business',cost:3,retry:true,writes:false,verification:'Customer orders and paid totals loaded',precondition:'Valid customer filters',stateChange:'None'},
  update_order:{title:'Update order status',permission:'update_orders',cost:4,retry:true,writes:true,verification:'Order status re-read in the write transaction',precondition:'Matching current status and valid approval',stateChange:'Update one order status'},
}

const recordId=z.object({id:z.string().min(1)}).passthrough()
const paymentRecord=recordId.extend({amount:z.number(),status:z.string(),orderId:z.string()})
const orderRecord=recordId.extend({status:z.string(),paymentStatus:z.string(),amount:z.number()})
const stockRecord=recordId.extend({available:z.number().int().nonnegative(),minimum:z.number().int().nonnegative(),sku:z.string()})

const outputSchemas:Record<Action,z.ZodType>={
  payment_rows:z.array(paymentRecord),
  payment_analysis:z.array(paymentRecord),
  sales_summary:z.object({summary:z.string(),rows:z.array(z.record(z.string(),z.string()))}),
  sales_report:recordId.extend({title:z.string(),status:z.literal('ready'),format:z.enum(['pdf','csv'])}),
  order_rows:z.array(orderRecord),
  stock_rows:z.array(stockRecord),
  restock:z.array(recordId.extend({title:z.string(),status:z.enum(['todo','in_progress','completed'])})),
  customer_rows:z.array(recordId.extend({name:z.string(),orderCount:z.number().int().nonnegative(),totalSpend:z.number()})),
  update_order:recordId.extend({status:z.enum(['pending','processing','shipped','delivered','cancelled'])}),
}

export function actionContract(action:Action) {
  return { ...registry[action], inputSchema:goalSchema, outputSchema:outputSchemas[action] }
}

function nextDay(value: string) { return new Date(Date.parse(value)+86400000).toISOString() }

export function clarify(interpretation: Interpretation) {
  if (interpretation.question) return interpretation.question
  if (!interpretation.objectives.length) return 'Which payments, orders, inventory, customers, or sales report should I work with?'
  for (const goal of interpretation.objectives) {
    if (goal.from && goal.through && goal.from>goal.through) return 'The start date falls after the end date. What date range should I use?'
    if (goal.goal==='update_order' && (!goal.id || !['pending','processing','shipped','delivered','cancelled'].includes(goal.status ?? ''))) return 'Which order ID and new order status should I use?'
    if (['sales','sales_report'].includes(goal.goal) && (!goal.from || !goal.through)) return 'What start and end dates should the sales calculation cover?'
    if ((goal.goal==='orders' && goal.status && !['pending','processing','shipped','delivered','cancelled'].includes(goal.status)) ||
        (goal.goal==='payments' && goal.status && !['pending','completed','failed','refunded'].includes(goal.status))) return 'Which record status should I filter by?'
  }
  const changes=interpretation.objectives.filter((goal)=>goal.goal==='update_order')
  if (changes.some((goal)=>changes.some((other)=>other.id===goal.id && other.status!==goal.status))) return 'The same order has conflicting requested statuses. Which final status should I use?'
  return undefined
}

export function filters(input: Goal) {
  return { id:input.id,customerId:input.customerId,status:input.status,from:input.from ? new Date(input.from).toISOString() : undefined,
    to:input.through ? nextDay(input.through) : undefined,category:input.category,query:input.name,lowStock:input.lowStock }
}

type Candidate = { action:Action; input:Goal; requires?:Candidate[] }
const paymentRead = (goal:Goal,status?:Goal['status']):Candidate => ({
  action:'payment_rows', input:{goal:'payments',id:goal.id,customerId:goal.customerId,from:goal.from,through:goal.through,status},
})

function variants(goal:Goal):Candidate[] {
  switch(goal.goal) {
    case 'payments': return [paymentRead(goal,goal.status)]
    case 'payment_failures': return ['failed',undefined].map((status)=>({action:'payment_analysis',input:goal,requires:[paymentRead(goal,status as Goal['status'])]}))
    case 'sales': return ['completed',undefined].map((status)=>({action:'sales_summary',input:goal,requires:[paymentRead(goal,status as Goal['status'])]}))
    case 'sales_report': return ['completed',undefined].map((status)=>({action:'sales_report',input:goal,requires:[paymentRead(goal,status as Goal['status'])]}))
    case 'orders': return [{action:'order_rows',input:goal}]
    case 'inventory': return [{action:'stock_rows',input:goal}]
    case 'customers': return [{action:'customer_rows',input:goal}]
    case 'restock': return [{action:'restock',input:goal,requires:[{action:'stock_rows',input:{goal:'inventory',id:goal.id,category:goal.category,lowStock:true}}]}]
    case 'update_order': return [{action:'update_order',input:goal,requires:[{action:'order_rows',input:{goal:'orders',id:goal.id}}]}]
  }
}

const normalized = (goal:Goal) => Object.fromEntries(Object.entries(goal).filter(([,value])=>value!==undefined).sort(([a],[b])=>a.localeCompare(b)))

export function plan(objectives:Goal[]) {
  let best: PlanNode[] = []
  let bestCost=Infinity
  let bestReads=Infinity
  function evaluate(combination:Candidate[]) {
    const nodes=new Map<string,PlanNode>()
    function add(candidate:Candidate):string {
      const deps=candidate.requires?.map(add) ?? []
      const key=JSON.stringify([candidate.action,normalized(candidate.input),deps])
      const item=nodes.get(key)
      if (item) return item.id
      const id=`step-${nodes.size+1}`
      nodes.set(key,{id,action:candidate.action,input:candidate.input,dependencies:deps})
      return id
    }
    combination.forEach(add)
    const result=[...nodes.values()]
    const cost=result.reduce((total,node)=>total+registry[node.action].cost,0)
    const broad=result.filter((node)=>node.action==='payment_rows' && !node.input.status).length
    if (cost<bestCost || (cost===bestCost && broad<bestReads)) { best=result;bestCost=cost;bestReads=broad }
  }
  function search(index:number,combination:Candidate[]) {
    if (index===objectives.length) { evaluate(combination);return }
    for (const candidate of variants(objectives[index])) search(index+1,[...combination,candidate])
  }
  search(0,[])
  return {steps:best,cost:bestCost}
}
