'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Background, Controls, Handle, MarkerType, MiniMap, Position, ReactFlow, type Edge, type Node, type NodeProps } from '@xyflow/react'
import { Activity, ArrowUpRight, Braces, CircleCheck, Database, FileClock, GitBranch, LoaderCircle, Maximize2, Play, RotateCcw, ShieldCheck, Sparkles, Workflow } from 'lucide-react'
import { intentService, workspaceService, type Intent, type Workflow as Run, type WorkflowStep, type WorkflowStatus } from '@/lib/services'
import { suggestions } from '@/lib/navigation'
import { Composer } from './overview'
import { Chart, date, Dialog, Empty, message, Notice, PanelHead, Payload, readable, ResourceState, useResource } from './shared'
import { ReportControls } from './report-controls'

const lifecycle = [
  ['Interpret intent', 'Resolve the objective'],
  ['Plan actions', 'Map dependencies'],
  ['Validate access', 'Evaluate permissions'],
  ['Retrieve data', 'Load required records'],
  ['Review approval', 'Review sensitive changes'],
  ['Execute action', 'Run the authorized API call'],
  ['Verify state', 'Check the resulting records'],
  ['Recover failure', 'Retry or resolve failures'],
]
const stageIcons = [Sparkles, GitBranch, ShieldCheck, Database, FileClock, Play, CircleCheck, RotateCcw]
const terminal: WorkflowStatus[] = ['completed', 'failed', 'cancelled', 'blocked', 'skipped']
type FlowNode = Node<{ title: string; caption?: string; status?: WorkflowStatus; icon: number }, 'action'>

function ActionNode({ data, selected }: NodeProps<FlowNode>) {
  const Icon = stageIcons[data.icon % stageIcons.length]
  return <div className={`action-node ${selected ? 'selected-node' : ''}`}>
    <Handle type="target" position={Position.Top} isConnectable={false} />
    <div className="action-head"><span><Icon size={16} /></span>{data.status && <Status value={data.status} />}</div>
    <strong>{data.title}</strong>{data.caption && <small>{data.caption}</small>}
    <Handle type="source" position={Position.Bottom} isConnectable={false} />
  </div>
}
const nodeTypes = { action: ActionNode }

function Status({ value }: { value: WorkflowStatus }) {
  return <span className={`workflow-status status-${value}`}><i />{readable(value)}</span>
}

function toGraph(steps: WorkflowStep[], guide: boolean) {
  const nodes: FlowNode[] = []
  const edges: Edge[] = []
  const edge = (source: string, target: string, animated = false) => edges.push({
    id: JSON.stringify([source, target]), source, target, animated,
    markerEnd: { type: MarkerType.ArrowClosed, color: '#8270db' },
    style: { stroke: '#8270db', strokeWidth: 1.4, strokeDasharray: guide ? '4 5' : undefined },
  })
  if (guide) {
    lifecycle.forEach(([title, caption], icon) => {
      nodes.push({ id: String(icon), position: { x: (icon % 2) * 244, y: Math.floor(icon / 2) * 137 }, type: 'action', data: { title, caption, icon } })
    })
    ;[[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [5, 7]].forEach(([a, b]) => edge(String(a), String(b)))
    return { nodes, edges }
  }
  const pending = new Map(steps.map((step) => [step.id, step]))
  const levels = new Map<string, number>()
  const lanes = new Map<number, number>()
  while (pending.size) {
    const ready = [...pending.values()].filter((step) => step.dependencies.every((id) => !pending.has(id)))
    const batch = ready.length ? ready : [...pending.values()]
    for (const step of batch) {
      const level = Math.max(0, ...step.dependencies.map((id) => (levels.get(id) ?? -1) + 1))
      const lane = lanes.get(level) ?? 0
      nodes.push({ id: step.id, type: 'action', position: { x: lane * 250, y: level * 137 }, data: { title: step.name, status: step.status, icon: 1, caption: step.durationMs == null ? undefined : `${step.durationMs} ms` } })
      lanes.set(level, lane + 1)
      levels.set(step.id, level)
      pending.delete(step.id)
    }
  }
  for (const step of steps) {
    for (const id of new Set(step.dependencies)) if (levels.has(id)) edge(id, step.id, ['running', 'retrying'].includes(step.status))
  }
  return { nodes, edges }
}

function Canvas({ steps, guide, select }: { steps: WorkflowStep[]; guide: boolean; select: (id: string) => void }) {
  const { nodes, edges } = useMemo(() => toGraph(steps, guide), [steps, guide])
  const [selected, setSelected] = useState('')
  const visibleNodes = useMemo(() => nodes.map((node) => ({ ...node, selected: node.id === selected })), [nodes, selected])
  function choose(id: string) {
    setSelected(id)
    select(id)
  }
  if (!nodes.length) return <div className="empty-canvas chart-grid"><Empty title="Waiting for a workflow" text="Submit an intent or open the stage guide." icon={GitBranch} /></div>
  return <div className="flow-canvas graph"><ReactFlow nodes={visibleNodes} edges={edges} nodeTypes={nodeTypes}
    onNodeClick={(_, node) => choose(node.id)}
    onNodesChange={(changes) => {
      const selectedChange = changes.find((change) => change.type === 'select' && change.selected)
      if (selectedChange?.type === 'select') choose(selectedChange.id)
    }}
    nodesDraggable={false} nodesConnectable={false} edgesFocusable={false} fitView fitViewOptions={{ padding: .18, maxZoom: 1.05 }} minZoom={.15} maxZoom={2}
    proOptions={{ hideAttribution: true }}>
    <Background color="var(--graph-dot)" gap={22} size={1.2} /><Controls showInteractive={false} />{!guide && <MiniMap zoomable pannable nodeColor="#8270db" maskColor="#0a0c1466" style={{ width: 108, height: 70 }} />}
  </ReactFlow></div>
}

function useRun() {
  const [run, setRun] = useState<Run>()
  const [pending, setPending] = useState<{ label: string; started: number }>()
  const [elapsed, setElapsed] = useState(0)
  const busy = pending !== undefined
  const [error, setError] = useState('')
  const lock = useRef(false)
  const revision = useRef(0)
  const apply = useCallback(async (action: () => Promise<Run>, replace = false, label = 'Checking workflow state') => {
    if (lock.current) return
    lock.current = true
    revision.current += 1
    setElapsed(0)
    setPending({ label, started: Date.now() })
    setError('')
    if (replace) setRun(undefined)
    try { setRun(await action()) }
    catch (failure) { setError(message(failure)) }
    finally { lock.current = false; setPending(undefined) }
  }, [])
  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => setElapsed(Math.floor((Date.now() - pending.started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [pending])
  const id = run?.id
  const status = run?.status
  const active = status && !terminal.includes(status) && status !== 'pending'
  useEffect(() => {
    if (!id || !active || busy) return
    let disposed = false
    let timer: ReturnType<typeof setTimeout>
    const version = revision.current
    async function poll(runId: string) {
      try {
        const next = await intentService.getWorkflowStatus(runId)
        if (!disposed && version === revision.current) {
          setRun(next)
          setError('')
        }
      } catch (failure) {
        if (!disposed && version === revision.current) setError(message(failure))
      } finally {
        if (!disposed) timer = setTimeout(() => void poll(runId), 5000)
      }
    }
    timer = setTimeout(() => void poll(id), 3000)
    return () => { disposed = true; clearTimeout(timer) }
  }, [id, active, busy])
  return { run, busy, pending, elapsed, error, apply }
}
type Controller = ReturnType<typeof useRun>

export function IntentCenter({ draft, consume }: { draft?: { text: string }; consume: () => void }) {
  const controller = useRun()
  const [intent, setIntent] = useState<Intent>()
  const [objective, setObjective] = useState('')
  const requestKey = useRef<{ text: string; key: string } | undefined>(undefined)
  const [historyTab, setHistoryTab] = useState<'suggestions' | 'history'>('suggestions')
  const history = useResource(intentService.listIntents)
  const { apply } = controller
  const reloadHistory = history.reload
  const submit = useCallback((text: string) => {
    void apply(async () => {
      setIntent(undefined)
      setObjective(text)
      const key = requestKey.current?.text === text ? requestKey.current.key : crypto.randomUUID()
      requestKey.current = { text, key }
      const result = await intentService.submitIntent(text, key)
      requestKey.current = undefined
      void workspaceService.trackInteraction('intent', 'intent').catch(() => {})
      setIntent(result.intent)
      reloadHistory()
      return result.workflow
    }, true, 'Interpreting objective and building plan')
  }, [apply, reloadHistory])
  useEffect(() => {
    if (!draft) return
    if (controller.busy) {
      if (draft.text.trim() === objective) consume()
      return
    }
    submit(draft.text)
    consume()
  }, [draft, controller.busy, objective, submit, consume])
  return <div className="intent-layout workspace-intent">
    <section className="panel intent-left">
      <PanelHead title="Objective" text="Describe the outcome you need." />
      <Composer submit={submit} compact busy={controller.busy} />
      <div className="segment-control" aria-label="Objective tools">
        <button aria-pressed={historyTab === 'suggestions'} onClick={() => setHistoryTab('suggestions')}>Suggestions</button>
        <button aria-pressed={historyTab === 'history'} onClick={() => setHistoryTab('history')}>History</button>
      </div>
      {historyTab === 'suggestions' ? <div className="intent-suggestion-list">{suggestions.map((text) => <button disabled={controller.busy} key={text} onClick={() => submit(text)}>{text}<ArrowUpRight size={13} /></button>)}</div> :
        history.data?.length ? <div className="intent-suggestion-list">{history.data.map((item) => <button key={item.id} disabled={!item.workflowId || controller.busy} onClick={() => {
          if (!item.workflowId) return
          const id = item.workflowId
          void controller.apply(async () => {
            const run = await intentService.getWorkflowStatus(id)
            setIntent(item)
            setObjective(item.objective)
            return run
          })
        }}>{item.objective}<ArrowUpRight size={13} /></button>)}</div> : <ResourceState {...history} empty="No command history" />}
      {objective && <div className="last-command"><span className="section-label">LATEST REQUEST</span><p>{objective}</p>
        {controller.error && !controller.run && <button className="text-action" disabled={controller.busy} onClick={() => submit(objective)}><RotateCcw size={13} /> Retry this objective</button>}
      </div>}
    </section>
    <Execution controller={controller} intent={intent} objective={objective} />
  </div>
}

export function WorkflowStudio() {
  const history = useResource(intentService.listWorkflows)
  const controller = useRun()
  const { apply } = controller
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState('')
  const analytics = useCallback(() => workspaceAnalytics(), [])
  const stats = useResource(analytics)
  const rows = history.data?.filter((run) => run.id.toLowerCase().includes(query.toLowerCase()) && (!filter || run.status === filter))
  useEffect(() => {
    const hash = window.location.hash.slice(1)
    if (hash && history.data) {
      const run = history.data.find(({ id }) => encodeURIComponent(id) === hash)
      if (run) void apply(() => intentService.getWorkflowStatus(run.id))
    }
  }, [history.data, apply])
  return <>
    <div className="studio-stats">{[
      ['Executions', stats.data?.executions],
      ['Success rate', stats.data?.successRate != null ? `${stats.data.successRate}%` : undefined],
      ['Average duration', stats.data?.averageDurationMs != null ? `${stats.data.averageDurationMs} ms` : undefined],
      ['Recovered runs', stats.data?.recoveredExecutions],
      ['Recovery rate', stats.data?.recoveryRate != null ? `${stats.data.recoveryRate}%` : undefined],
      ['Blocked runs', stats.data?.blockedExecutions],
    ].map(([label, value]) => <div className="panel studio-stat" key={label}><span>{label}</span><strong>{value ?? '—'}</strong></div>)}</div>
    <section className="panel"><PanelHead title="Execution history"><button className="button-outline" onClick={history.reload}>Refresh</button></PanelHead>
      <div className="record-filters"><input aria-label="Search workflow ID" placeholder="Search workflow ID…" value={query} onChange={(event) => setQuery(event.target.value)} />
        <select aria-label="Workflow status" value={filter} onChange={(event) => setFilter(event.target.value)}><option value="">All statuses</option>{['pending', 'running', 'completed', 'failed', 'retrying', 'awaiting_approval', 'blocked', 'cancelled'].map((value) => <option key={value} value={value}>{readable(value)}</option>)}</select></div>
      {rows?.length ? rows.map((run) => <button className="list-record run-row" key={run.id} disabled={controller.busy} onClick={() => void controller.apply(() => intentService.getWorkflowStatus(run.id))}><Workflow size={16} /><strong>{run.id}</strong><small>{date(run.createdAt)}</small><Status value={run.status} /></button>) :
        <ResourceState {...history} empty={history.data?.length ? 'No matching workflows' : 'No workflow executions'} />}
    </section>
    <div className="workspace-intent studio-layout"><Execution controller={controller} /></div>
  </>
}

const workspaceAnalytics = () => workspaceService.analytics('30')

function Execution({ controller, intent, objective }: { controller: Controller; intent?: Intent; objective?: string }) {
  const { run, busy, pending, elapsed, error, apply } = controller
  const [guide, setGuide] = useState(false)
  const [full, setFull] = useState(false)
  const [selection, setSelection] = useState('')
  const [tab, setTab] = useState('Intent')
  const [answer, setAnswer] = useState('')
  const [modal, setModal] = useState<'approval' | 'cancel'>()
  const step = run?.steps.find(({ id }) => id === selection)
  const steps = useMemo(() => run?.steps ?? [], [run?.steps])
  const failedStep = steps.find(({ status, error }) => (status === 'failed' || status === 'blocked') && error)
  const done = steps.filter(({ status }) => status === 'completed').length
  const approval = run?.approval
  const inspected = run?.intent ?? intent
  const select = useCallback((id: string) => { setSelection(id); setTab('Actions') }, [])
  const refresh = () => run && apply(() => intentService.getWorkflowStatus(run.id))
  const handleApproval = (accept: boolean) => {
    if (!approval || !run) return
    void apply(async () => {
      if (accept) await intentService.approveAction(approval.id)
      else await intentService.rejectAction(approval.id)
      setModal(undefined)
      return intentService.executeWorkflow(run.id)
    }, false, accept ? 'Recording approval and verifying changes' : 'Recording rejection')
  }
  const graphGuide = !run && guide
  return <>
    <section className="panel intent-workflow">
      <PanelHead title={graphGuide ? 'Workflow stage guide' : 'Workflow canvas'} text={graphGuide ? 'Reference stages for intent execution' : run ? run.id : 'Execution plans appear after submission'}>
        <div className="button-row">
          {!run && <button className="button-outline" aria-pressed={guide} onClick={() => setGuide(!guide)}>{guide ? 'Hide guide' : 'Stage guide'}</button>}
          <button className="icon-button" aria-label="Fullscreen workflow" onClick={() => setFull(true)}><Maximize2 size={16} /></button>
        </div>
      </PanelHead>
      <div className="execution-body">
        <Notice error={error || (failedStep && `${failedStep.name}: ${failedStep.error}`)} />
        {failedStep && <button className="text-action" onClick={() => select(failedStep.id)}>Inspect {failedStep.name.toLowerCase()}</button>}
        <div className="execution-status">
          {pending ? <span className="button-row"><LoaderCircle className="spin" size={14} aria-hidden="true" /><span role="status">{pending.label}…</span><span aria-hidden="true">{elapsed}s elapsed</span></span> :
            <span>{run ? `${done} / ${steps.length} steps completed` : graphGuide ? 'Reference only' : 'No active execution'}</span>}
          {run && <Status value={run.status} />}
        </div>
        {run && <progress aria-label="Workflow progress" value={done} max={steps.length || 1} />}
        <Canvas key={`${run?.id ?? 'none'}-${graphGuide}-${steps.length}`} steps={steps} guide={graphGuide} select={graphGuide ? () => {} : select} />
        {run && <div className="button-row workflow-actions">
          {['pending', 'running', 'retrying', 'awaiting_approval'].includes(run.status) && !run.clarification && approval?.status !== 'pending' && <button className="button-primary" disabled={busy} onClick={() => void apply(() => intentService.executeWorkflow(run.id), false, 'Executing workflow and verifying results')}><Play size={13} /> {run.status === 'pending' ? 'Execute' : 'Continue execution'}</button>}
          <button className="button-outline" disabled={busy} onClick={refresh}><RotateCcw size={13} /> Refresh</button>
          {!terminal.includes(run.status) && <button className="button-outline" disabled={busy} onClick={() => setModal('cancel')}>Cancel workflow</button>}
        </div>}
        {run?.clarification && <form className="review-card" onSubmit={(event) => {
          event.preventDefault()
          if (answer.trim()) void apply(async () => {
            const updated = await intentService.submitClarification(run.id, answer.trim())
            setAnswer('')
            return updated
          }, false, 'Interpreting clarification')
        }}><strong>Clarification required</strong><p>{run.clarification.question}</p>
          {run.clarification.options?.length ? <select aria-label="Clarification answer" value={answer} onChange={(event) => setAnswer(event.target.value)}><option value="">Select an answer</option>{run.clarification.options.map((option) => <option key={option}>{option}</option>)}</select> :
            <input aria-label="Clarification answer" value={answer} onChange={(event) => setAnswer(event.target.value)} />}
          <button className="button-primary" disabled={busy || !answer.trim()}>Submit answer</button>
        </form>}
        {approval?.status === 'pending' && <div className="review-card"><strong>Approval required</strong><p>{approval.action} · {approval.affectedRecords.length} affected records</p><button className="button-outline" onClick={() => setModal('approval')}>Review proposed changes</button></div>}
      </div>
    </section>
    <aside className="panel inspector">
      <PanelHead title="Execution inspector" text="Inputs, decisions, and evidence" />
      <div className="segment-control inspector-switch">{['Intent', 'Actions', 'Access', 'Logs', 'Verification'].map((item) => <button key={item} aria-pressed={item === tab} onClick={() => setTab(item)}>{item}</button>)}</div>
      <div className="inspector-content">
        {tab === 'Intent' && <><h4>Objective</h4><p>{inspected?.objective ?? (run ? `Intent ${run.intentId}` : objective || 'No objective submitted.')}</p><h4>Interpretation</h4><p>{inspected?.interpretation ?? 'No interpretation returned.'}</p><h4>Parameters</h4><Payload value={inspected?.parameters} />{run && <><h4>Execution metrics</h4><p>{run.planCost ?? '—'} plan cost units · {run.recoveries ?? 0} recovery attempts{run.durationMs != null ? ` · ${run.durationMs} ms wall time` : ''}</p></>}</>}
        {tab === 'Actions' && (step ? <><h4>{step.name}</h4><Status value={step.status} /><h4>Dependencies</h4><p>{step.dependencies.map((id) => steps.find((item) => item.id === id)?.name ?? id).join(', ') || 'None'}</p><h4>Input</h4><Payload value={step.input} /><h4>Output</h4><Payload value={step.output} /><Notice error={step.error} />
          {step.status === 'failed' && run?.status === 'failed' && <button className="button-outline" disabled={busy} onClick={() => void apply(() => intentService.retryWorkflowStep(run.id, step.id), false, 'Retrying action and verifying results')}><RotateCcw size={14} /> Retry step</button>}</> :
          <Empty title="Select an action" text="Inspect its dependencies, inputs, and outputs." icon={Braces} />)}
        {tab === 'Access' && (run?.permissions?.length ? run.permissions.map((item, index) => <div className="list-record" key={index}><div><strong>{item.operation}</strong><p>{readable(item.role)} · {readable(item.decision)}</p></div></div>) : <Empty title="No permission decisions" text="Decisions are returned by the backend." icon={ShieldCheck} />)}
        {tab === 'Logs' && (run?.events?.length ? run.events.map((event) => <div className="list-record" key={event.id}><div><strong>{event.message}</strong><p>{date(event.timestamp)} · {readable(event.status)}</p></div></div>) : <Empty title="No execution logs" icon={FileClock} />)}
        {tab === 'Verification' && <Payload value={step?.verification ?? run?.verification} />}
      </div>
    </aside>
    <section className="panel intent-results"><PanelHead title="Results" text="Structured output from the workflow backend" />
      {run?.results?.length ? run.results.map((result, index) => <div className="result-item" key={index}><h4>{result.title}</h4>
        {result.kind === 'chart' ? <Chart name={result.title} points={result.points} /> : result.kind === 'report' ? <ReportControls report={result.report} /> : <ResultTable rows={result.rows} />}
      </div>) : <Empty title="No results to display" text="Returned records, tasks, charts, and reports appear here." icon={Activity} />}
    </section>
    {full && <Dialog title={graphGuide ? 'Workflow stage guide' : 'Workflow canvas'} onClose={() => setFull(false)} wide><Canvas steps={steps} guide={graphGuide} select={graphGuide ? () => {} : (id) => { select(id); setFull(false) }} /></Dialog>}
    {modal === 'approval' && approval && <Dialog title="Review sensitive action" onClose={() => setModal(undefined)}>
      <strong>{approval.action}</strong><p>{approval.reason} · {readable(approval.risk)} risk</p><h4>Affected records</h4><Payload value={approval.affectedRecords} /><h4>Proposed changes</h4><Payload value={approval.expectedChanges} /><Notice error={error} />
      <div className="button-row"><button className="button-primary" disabled={busy} onClick={() => handleApproval(true)}>Approve</button><button className="button-outline" disabled={busy} onClick={() => handleApproval(false)}>Reject</button></div>
    </Dialog>}
    {modal === 'cancel' && run && <Dialog title="Cancel workflow?" onClose={() => setModal(undefined)}><p>Request cancellation of workflow {run.id}. Review its final state after the backend responds.</p><Notice error={error} /><button className="button-primary" disabled={busy} onClick={() => void apply(async () => {
      const updated = await intentService.cancelWorkflow(run.id)
      setModal(undefined)
      return updated
    })}>Confirm cancellation</button></Dialog>}
  </>
}

export function ResultTable({ rows }: { rows: Record<string, string | number | boolean | null>[] }) {
  const headers = Array.from(new Set(rows.flatMap(Object.keys)))
  return rows.length ? <div className="table-scroll"><table className="record-table"><thead><tr>{headers.map((header) => <th key={header}>{readable(header)}</th>)}</tr></thead><tbody>
    {rows.map((row, index) => <tr key={index}>{headers.map((header) => <td key={header}>{row[header] == null ? '—' : String(row[header])}</td>)}</tr>)}
  </tbody></table></div> : <Empty title="No rows returned" />
}
