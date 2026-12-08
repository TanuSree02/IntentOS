import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { ApprovalRequest, Intent, InventoryItem, Order, Permission, Report, Transaction, Workflow, WorkflowResult, WorkflowStatus, WorkflowStep } from '@/lib/services'
import { customers, eventView, inventory, mutate, orders, reportView, restockPayload, rows, salesSnapshot, taskView, transactions, type EventRow } from './business'
import { interpret } from './gemini'
import { withActionRetry } from './retry'
import { actionContract, clarify, filters, interpretationSchema, plan, registry, type Interpretation, type PlanNode } from './planner'
import { HttpError, logAudit, permitted, type Actor } from './supabase'

type Scalar = string | number | boolean | null
type ResultRow = Record<string,Scalar>
type Step = PlanNode & { status:WorkflowStatus; output?:unknown; result?:WorkflowResult; error?:string; durationMs?:number; verification?:string; prepared?:object }
type State = { status:WorkflowStatus; steps:Step[]; clarification?:{question:string}; interpretation:Interpretation; recoveries:number; cost:number; permissions?:Permission[] }
type RunRow = { id:string; intent_id:string; user_id:string; created_at:string; started_at:string|null; completed_at:string|null; revision:number; state:State; lease_token:string|null; cancel_requested?:boolean }
type IntentRow = { id:string; objective:string; created_at:string; interpretation:string; parameters:Interpretation; workflows?:{id:string} | {id:string}[] | null }
type ApprovalRow = { id:string; workflow_id:string; step_id:string; action:string; affected_records:string[]; expected_changes:unknown; reason:string; risk:ApprovalRequest['risk']; status:ApprovalRequest['status']; expires_at:string; user_id:string }
type RunContext = { actor:Actor; run:RunRow; lease:string }

const loggedStates = ['completed','failed','blocked','cancelled'] as const
const terminal = (status:WorkflowStatus)=>loggedStates.some((item)=>item===status)
const errorMessage = (error:unknown)=>error instanceof HttpError ? error.message : 'Action failed. Review its inputs before retrying.'

function build(interpretation:Interpretation):State {
  const question=clarify(interpretation)
  const planned=question ? {steps:[],cost:0} : plan(interpretation.objectives)
  return {status:'pending',steps:planned.steps.map((step)=>({...step,status:'pending'})),interpretation,
    clarification:question ? {question} : undefined,recoveries:0,cost:planned.cost}
}

function viewIntent(row:IntentRow, workflowId?:string):Intent {
  return { id:row.id,objective:row.objective,createdAt:row.created_at,interpretation:row.interpretation,parameters:row.parameters,
    workflowId:workflowId ?? (Array.isArray(row.workflows) ? row.workflows[0]?.id : row.workflows?.id) }
}

function approvalView(item:ApprovalRow):ApprovalRequest {
  return {id:item.id,workflowId:item.workflow_id,action:item.action,affectedRecords:item.affected_records,
    expectedChanges:item.expected_changes,reason:item.reason,risk:item.risk,status:item.status==='pending' && Date.parse(item.expires_at)<=Date.now() ? 'expired' : item.status,expiresAt:item.expires_at}
}

async function locate(actor:Actor,id:string) {
  return rows<RunRow>(actor.db.from('workflows').select('*').eq('workspace_id',actor.workspaceId).eq('id',z.uuid().parse(id)).eq('user_id',actor.profile.id).single())
}

async function runView(actor:Actor,run:RunRow,details=true):Promise<Workflow> {
  const state=run.state
  const [events,approvalList,original]=details ? await Promise.all([
    rows<EventRow[]>(actor.db.from('execution_events').select('*').eq('workspace_id',actor.workspaceId).eq('workflow_id',run.id).eq('user_id',actor.profile.id).order('timestamp',{ascending:false}).limit(100)),
    rows<ApprovalRow[]>(actor.db.from('approvals').select('*').eq('workspace_id',actor.workspaceId).eq('workflow_id',run.id).eq('user_id',actor.profile.id).order('expires_at',{ascending:false}).limit(30)),
    getIntent(actor,run.intent_id),
  ]) : [[],[],undefined]
  const waiting=state.steps.find((step)=>step.status==='awaiting_approval')
  const approval=approvalList.find((item)=>item.step_id===waiting?.id)
  const steps:WorkflowStep[]=state.steps.map((step)=>({
    id:step.id,workflowId:run.id,name:registry[step.action].title,status:step.status,dependencies:step.dependencies,
    durationMs:step.durationMs,input:step.input,output:step.output,verification:step.verification,error:step.error,
  }))
  return {id:run.id,intentId:run.intent_id,createdAt:run.created_at,status:state.status,completedAt:run.completed_at ?? undefined,steps,
    intent:original ? viewIntent(original,run.id) : undefined,clarification:state.clarification,permissions:state.permissions,events:events.map(eventView),
    approval:approval ? approvalView(approval) : undefined,
    results:state.steps.flatMap((step)=>step.status==='completed' && step.result ? [step.result] : []),
    durationMs:run.started_at && run.completed_at ? Date.parse(run.completed_at)-Date.parse(run.started_at) : undefined,
    planCost:state.cost,recoveries:state.recoveries,
    verification:state.status==='completed' ? 'All planned actions completed and their registered verification checks passed.' : undefined,
  }
}

async function save(context:RunContext,text:string,step?:Step,updateIntent=false) {
  const {actor,run,lease}=context
  const saved=await rows<boolean>(actor.db.rpc('intentos_save',{actor:actor.profile.id,run_key:run.id,lease,plan:run.state,event_message:text,step_key:step?.id ?? null,update_intent:updateIntent}))
  if (!saved) throw new HttpError(409,'Another request changed this workflow. Refresh it.')
}

async function runLocked<T>(actor:Actor,id:string,fn:(context:RunContext)=>Promise<T>) {
  const lease=randomUUID()
  const now=new Date()
  const run=await rows<RunRow|null>(actor.db.from('workflows').update({
    lease_token:lease,lease_until:new Date(now.valueOf()+70000).toISOString(),
  }).eq('id',z.uuid().parse(id)).eq('user_id',actor.profile.id).eq('workspace_id',actor.workspaceId)
    .or(`lease_until.is.null,lease_until.lt.${now.toISOString()}`).select('*').maybeSingle())
  if (!run) {
    await locate(actor,id)
    throw new HttpError(409,'This workflow is already being processed. Refresh to see its progress.')
  }
  try { return await fn({actor,run,lease}) }
  finally {
    await actor.db.from('workflows').update({lease_token:null,lease_until:null}).eq('workspace_id',actor.workspaceId).eq('id',id).eq('lease_token',lease)
  }
}

function mutationKey(context:RunContext,step:Step,id='') {
  const hex=createHash('sha256').update(JSON.stringify([context.run.id,step.id,id])).digest('hex')
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-4${hex.slice(13,16)}-8${hex.slice(17,20)}-${hex.slice(20,32)}`
}

function capped<T>(data:T[]):T[] {
  if (data.length>500) throw new HttpError(422,'The workflow matched more than 500 records. Use a narrower filter.')
  return data
}
function result(kind:'table'|'records'|'tasks',title:string,data:ResultRow[]):WorkflowResult { return {kind,title,rows:data} }
function dependency<T>(context:RunContext,step:Step) {
  const value=context.run.state.steps.find(({id})=>id===step.dependencies[0])?.output
  if (!Array.isArray(value)) throw new HttpError(409,'The required dependency did not return records.')
  return value as T[]
}
const mutationInput = z.object({id:z.string(),status:z.string(),previousStatus:z.string()})

async function doAction(context:RunContext,step:Step,approval:boolean):Promise<{output:unknown;result?:WorkflowResult}> {
  const {actor,run,lease}=context
  const input=actionContract(step.action).inputSchema.parse(step.input)
  const filter=filters(input)
  const mutation={id:run.id,lease,stepId:step.id,approval}
  switch(step.action) {
    case 'payment_rows': {
      const output=capped(await transactions(actor,filter))
      const feedsAnother=run.state.steps.some((node)=>node.dependencies.includes(step.id))
      const explicitlyRequested=run.state.interpretation.objectives.some((g)=>g.goal==='payments' &&
        g.id===input.id && g.customerId===input.customerId && g.from===input.from && g.through===input.through && g.status===input.status)
      return {output,result:!feedsAnother || explicitlyRequested ? result('table','Payment records',output.map((p)=>({id:p.id,order:p.orderId,amount:p.amount,status:p.status,method:p.method,reason:p.failureReason ?? null}))) : undefined}
    }
    case 'payment_analysis': {
      const output=dependency<Transaction>(context,step).filter((item)=>item.status==='failed')
      const counts=new Map<string,number>()
      for (const item of output) {
        const reason=item.failureReason ?? 'Unspecified'
        counts.set(reason,(counts.get(reason) ?? 0)+1)
      }
      return {output,result:result('table','Payment failure analysis',Array.from(counts,([reason,count])=>({reason,count,transactions:output.filter((item)=>(item.failureReason ?? 'Unspecified')===reason).map((item)=>item.id).join(', ')})))}
    }
    case 'sales_summary': {
      const payments=dependency<Transaction>(context,step).filter((p)=>p.status==='completed')
      const snapshot=await salesSnapshot(actor,filter.from!,filter.to,payments)
      return {output:snapshot,result:result('table','Sales summary',[{summary:snapshot.summary}])}
    }
    case 'sales_report': {
      const payments=dependency<Transaction>(context,step).filter((p)=>p.status==='completed')
      const snapshot=await salesSnapshot(actor,filter.from!,filter.to,payments)
      const payload={title:`Sales report · ${input.from} to ${input.through}`,format:input.format ?? 'pdf',snapshot}
      const record=reportView(await mutate<Parameters<typeof reportView>[0]>(actor,'report',payload,mutationKey(context,step),mutation))
      return {output:record,result:{kind:'report',title:record.title,report:record as Report}}
    }
    case 'order_rows': {
      const output=capped(await orders(actor,filter))
      return {output,result:result('table','Order records',output.map((o)=>({id:o.id,customer:o.customerId,amount:o.amount,status:o.status,payment:o.paymentStatus})))}
    }
    case 'stock_rows': {
      const output=capped(await inventory(actor,filter))
      return {output,result:result('table','Inventory levels',output.map((p)=>({id:p.id,SKU:p.sku,name:p.name,available:p.available,minimum:p.minimum})))}
    }
    case 'customer_rows': {
      const output=capped(await customers(actor,filter))
      return {output,result:result('table','Customer analysis',output.map((p)=>({id:p.id,name:p.name,orders:p.orderCount,spend:p.totalSpend})))}
    }
    case 'restock': {
      const items=dependency<InventoryItem>(context,step)
      if (items.length>25) throw new HttpError(422,'Restocking is limited to 25 records per operation. Specify a category or product.')
      const output=[]
      for (const item of items) {
        const saved=await mutate<Parameters<typeof taskView>[0]>(actor,'restock',restockPayload(item),mutationKey(context,step,item.id),mutation)
        output.push(taskView(saved))
      }
      return {output,result:result('tasks','Open restocking tasks',output.map((task)=>({id:task.id,title:task.title,priority:task.priority,status:task.status})))}
    }
    case 'update_order': {
      const payload=mutationInput.parse(step.prepared)
      const saved=await mutate<{id:string;status:string}>(actor,'order_status',payload,mutationKey(context,step),mutation)
      return {output:saved,result:result('records','Updated order',[{id:saved.id,status:saved.status,previousStatus:payload.previousStatus}])}
    }
  }
}

async function approvalNeeded(context:RunContext,step:Step) {
  const {actor,run}=context
  if (step.action!=='update_order' && !(step.action==='restock' && !actor.demo && actor.profile.require_review)) return false
  const pending=await rows<ApprovalRow|null>(actor.db.from('approvals').select('*').eq('workspace_id',actor.workspaceId).eq('workflow_id',run.id).eq('step_id',step.id).maybeSingle())
  if (pending) {
    if (pending.status==='rejected' || Date.parse(pending.expires_at)<=Date.now()) throw new HttpError(409,'Approval was rejected or expired. Submit a fresh objective for review.')
    if (pending.status==='approved') {
      if (step.action==='update_order') step.prepared=mutationInput.parse(pending.expected_changes)
      return false
    }
  } else {
    const available=step.action==='update_order' ? dependency<Order>(context,step) : dependency<InventoryItem>(context,step)
    if (!available.length && step.action==='restock') return false
    if (!available.length) throw new HttpError(404,'The target order was not found.')
    if (available.length>25) throw new HttpError(422,'Approval supports at most 25 affected records.')
    const changes=step.action==='update_order' ? {id:available[0].id,status:step.input.status,previousStatus:(available[0] as Order).status} :
      {operation:'Create one open restocking task per item',items:(available as InventoryItem[]).map(restockPayload)}
    await rows(actor.db.from('approvals').insert({workflow_id:run.id,user_id:actor.profile.id,step_id:step.id,
      action:registry[step.action].title,affected_records:available.map((record)=>record.id),expected_changes:changes,
      reason:'Review the proposed changes before execution.',risk:step.action==='update_order' ? 'high' : 'medium',
    }))
  }
  step.status='awaiting_approval'
  run.state.status='awaiting_approval'
  await save(context,'Approval required',step)
  return true
}

async function execute(context:RunContext) {
  const {actor,run}=context
  const state=run.state
  if (terminal(state.status) || state.clarification) return
  const decisions:Permission[]=await Promise.all([...new Set(state.steps.map((step)=>registry[step.action].permission))].map(async (permission)=>{
    try { await permitted(actor,permission,false);return {operation:permission,role:actor.profile.role,decision:'allowed'} }
    catch (error) {
      if (!(error instanceof HttpError) || error.status!==403) throw error
      return {operation:permission,role:actor.profile.role,decision:'denied'}
    }
  }))
  state.permissions=decisions
  if (decisions.some((item)=>item.decision==='denied')) {
    state.status='blocked'
    state.steps.filter((step)=>step.status!=='completed').forEach((step)=>{ step.status='blocked';step.error='Permission denied for one or more required actions.' })
    await save(context,'Permission denied for workflow')
    return
  }
  const deadline=Date.now()+36000
  state.status='running'
  for (const step of state.steps) if (step.status==='running') {step.status='retrying';state.recoveries++}
  await save(context,'Workflow execution started or resumed')
  while (Date.now()<deadline) {
    const cancellation=await rows<{cancel_requested:boolean}>(actor.db.from('workflows').select('cancel_requested').eq('workspace_id',actor.workspaceId).eq('id',run.id).single())
    if (cancellation.cancel_requested) {
      await cancel(context)
      return
    }
    if (state.steps.every((step)=>step.status==='completed')) {
      state.status='completed'
      await save(context,'Workflow completed and verified')
      return
    }
    const ready=state.steps.filter((step)=>['pending','retrying','awaiting_approval'].includes(step.status) &&
      step.dependencies.every((id)=>state.steps.some((other)=>other.id===id && other.status==='completed')))
    if (!ready.length) {
      state.status='failed'
      await save(context,'No remaining actions have satisfied dependencies')
      return
    }
    const read=ready.filter((step)=>!registry[step.action].writes)
    const batch=read.length ? read : ready.slice(0,1)
    const approvedStep=batch[0]
    try {
      if (!read.length && await approvalNeeded(context,approvedStep)) return
    } catch (error) {
      approvedStep.status='failed'
      approvedStep.error=errorMessage(error)
      state.status='failed'
      await save(context,approvedStep.error,approvedStep)
      return
    }
    for (const step of batch) {step.status='running';delete step.error}
    await save(context,`Running ${batch.map((step)=>registry[step.action].title).join(', ')}`)
    await Promise.all(batch.map(async (step)=>{
      const started=Date.now()
      try {
        const def=actionContract(step.action)
        await permitted(actor,def.permission,false)
        const needsApproval=step.action==='update_order' || (step.action==='restock' && !actor.demo && actor.profile.require_review)
        const outcome=await withActionRetry(()=>doAction(context,step,needsApproval),{
          eligible:def.retry,deadline,onRetry:()=>{state.recoveries++},
        })
        if (!def.outputSchema.safeParse(outcome.output).success) throw new HttpError(502,'The action returned a result that did not match its expected schema.')
        Object.assign(step,outcome,{status:'completed',verification:def.verification})
      } catch (error) {
        step.status=error instanceof HttpError && error.status===403 ? 'blocked' : 'failed'
        step.error=errorMessage(error)
      } finally {step.durationMs=Date.now()-started}
    }))
    const failure=batch.find((step)=>step.status!=='completed')
    if (failure) state.status=failure.status==='blocked' ? 'blocked' : 'failed'
    await save(context,failure ? `${registry[failure.action].title}: ${failure.error}` : `Verified ${batch.map((step)=>registry[step.action].title).join(', ')}`,failure)
    if (failure) {
      const cancellation=await rows<{cancel_requested:boolean}>(actor.db.from('workflows').select('cancel_requested').eq('workspace_id',actor.workspaceId).eq('id',run.id).single())
      if (cancellation.cancel_requested) {
        state.status='running'
        await cancel(context)
      }
      return
    }
  }
  await save(context,'Execution checkpoint saved. Continue to run the remaining steps.')
}

async function cancel(context:RunContext) {
  if (terminal(context.run.state.status)) return
  context.run.state.status='cancelled'
  for (const step of context.run.state.steps) if (step.status!=='completed') step.status='cancelled'
  await save(context,'Workflow cancelled. Completed changes remain recorded.')
}

async function getIntent(actor:Actor,id:string) {
  return rows<IntentRow>(actor.db.from('intents').select('*').eq('workspace_id',actor.workspaceId).eq('id',z.uuid().parse(id)).eq('user_id',actor.profile.id).single())
}

async function submitPlan(actor:Actor,objective:string,key:string) {
  const prior=await rows<IntentRow|null>(actor.db.from('intents').select('*,workflows(id)').eq('workspace_id',actor.workspaceId).eq('user_id',actor.profile.id).eq('request_id',key).maybeSingle())
  if (prior) {
    if (prior.objective!==objective) throw new HttpError(409,'This request key was used for another objective.')
    const intent=viewIntent(prior)
    return {intent,workflow:await runView(actor,await locate(actor,intent.workflowId!))}
  }
  const previous=await rows<IntentRow|null>(actor.db.from('intents').select('parameters').eq('workspace_id',actor.workspaceId).eq('user_id',actor.profile.id).order('created_at',{ascending:false}).limit(1).maybeSingle())
  const context=previous ? interpretationSchema.safeParse(previous.parameters) : undefined
  let interpreted: Interpretation
  try { interpreted=await interpret(objective,context?.success ? {previous:context.data} : undefined) }
  catch(error) {
    await logAudit(actor,'Intent interpretation failed','allowed','failed',{error:errorMessage(error)})
    throw error
  }
  const workflowId=await rows<string>(actor.db.rpc('intentos_submit',{actor:actor.profile.id,request_key:key,objective_text:objective,
    interpreted:interpreted.summary,params:interpreted,plan:build(interpreted)}))
  const run=await locate(actor,workflowId)
  return {intent:viewIntent(await getIntent(actor,run.intent_id),run.id),workflow:await runView(actor,run)}
}

const inFlightPlans=new Map<string,{objective:string;response:ReturnType<typeof submitPlan>}>()

export async function workflowRequest(actor:Actor,path:string[],method:string,body:unknown,key:string) {
  const [area,id,action,stepId,operation]=path
  await permitted(actor,'use_intents')
  if (area==='intents' && !id && method==='GET') {
    return (await rows<IntentRow[]>(actor.db.from('intents').select('*,workflows(id)').eq('workspace_id',actor.workspaceId).eq('user_id',actor.profile.id).order('created_at',{ascending:false}).limit(100))).map((item)=>viewIntent(item))
  }
  if (area==='intents' && !id && method==='POST') {
    const {objective}=z.object({objective:z.string().trim().min(1).max(4000)}).parse(body)
    const requestId=`${actor.profile.id}:${key}`
    const existing=inFlightPlans.get(requestId)
    if (existing) {
      if (existing.objective!==objective) throw new HttpError(409,'This request key was used for another objective.')
      return existing.response
    }
    const response=submitPlan(actor,objective,key)
    inFlightPlans.set(requestId,{objective,response})
    try { return await response }
    finally { inFlightPlans.delete(requestId) }
  }
  if (area==='intents' && id && action==='workflow' && method==='POST') {
    const run=await rows<RunRow>(actor.db.from('workflows').select('*').eq('workspace_id',actor.workspaceId).eq('intent_id',z.uuid().parse(id)).eq('user_id',actor.profile.id).single())
    return runView(actor,run)
  }
  if (area==='workflows' && !id && method==='GET') {
    const list=await rows<RunRow[]>(actor.db.from('workflows').select('*').eq('workspace_id',actor.workspaceId).eq('user_id',actor.profile.id).order('created_at',{ascending:false}).limit(50))
    return Promise.all(list.map((run)=>runView(actor,run,false)))
  }
  if (area==='workflows' && id && !action && method==='GET') return runView(actor,await locate(actor,id))
  if (area==='workflows' && id && method==='POST') {
    if (action==='cancel') {
      const run=await locate(actor,id)
      if (terminal(run.state.status)) return runView(actor,run)
      await rows(actor.db.from('workflows').update({cancel_requested:true}).eq('workspace_id',actor.workspaceId).eq('id',id).eq('user_id',actor.profile.id))
      try { await runLocked(actor,id,cancel) }
      catch(error) {if (!(error instanceof HttpError) || error.status!==409) throw error}
      return runView(actor,await locate(actor,id))
    }
    await runLocked(actor,id,async (context)=>{
      const state=context.run.state
      if (action==='execute') {
        if (state.clarification) throw new HttpError(409,'Answer the clarification before executing.')
        await execute(context)
      } else if (action==='clarification') {
        if (!state.clarification || state.status!=='pending') throw new HttpError(409,'This workflow is not waiting for clarification.')
        const {answer}=z.object({answer:z.string().trim().min(1).max(600)}).parse(body)
        const source=await getIntent(actor,context.run.intent_id)
        const interpreted=await interpret(source.objective,{previous:state.interpretation,answer})
        context.run.state=build(interpreted)
        await save(context,'Clarification processed and workflow plan updated',undefined,true)
      } else if (action==='steps' && stepId && operation==='retry') {
        const step=state.steps.find((item)=>item.id===stepId)
        if (!step || state.status!=='failed' || step.status!=='failed' || !registry[step.action].retry) throw new HttpError(409,'This step cannot be retried.')
        step.status='retrying'
        state.status='retrying'
        state.recoveries++
        await save(context,'Retry requested',step)
        await execute(context)
      } else throw new HttpError(404,'Workflow endpoint not found.')
    })
    return runView(actor,await locate(actor,id))
  }
  if (area==='approvals' && !id && method==='GET') {
    await permitted(actor,'approve_changes')
    const list=await rows<ApprovalRow[]>(actor.db.from('approvals').select('*').eq('workspace_id',actor.workspaceId).eq('status','pending').gt('expires_at',new Date().toISOString()).order('expires_at').limit(50))
    return list.map(approvalView)
  }
  if (area==='approvals' && id && ['approve','reject'].includes(action) && method==='POST') {
    await permitted(actor,'approve_changes')
    const approval=await rows<ApprovalRow>(actor.db.rpc('intentos_decide',{actor:actor.profile.id,approval_key:z.uuid().parse(id),accept:action==='approve'}).single())
    return approvalView(approval)
  }
  throw new HttpError(404,'Workflow endpoint not found.')
}
