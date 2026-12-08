'use client'

import Link from 'next/link'
import { useCallback, useState } from 'react'
import { Activity, ArrowRight, ArrowUpRight, CircleDollarSign, ClipboardList, Command, Layers3, Package, Send, Sparkles, Workflow } from 'lucide-react'
import { intentService, workspaceService } from '@/lib/services'
import { suggestions } from '@/lib/navigation'
import { Chart, date, money, PanelHead, readable, ResourceState, useResource } from './shared'

export function Composer({ submit, compact = false, busy = false }: { submit: (text: string) => void; compact?: boolean; busy?: boolean }) {
  const [text, setText] = useState('')
  function run() {
    if (busy || !text.trim()) return
    submit(text.trim())
    setText('')
  }
  return <form className={compact ? 'intent-input-box' : 'command-composer'} onSubmit={(event) => { event.preventDefault(); run() }}>
    {!compact && <Sparkles size={20} className="composer-spark" />}
    <textarea aria-label="Describe an objective" value={text} onChange={(event) => setText(event.target.value)} maxLength={4000}
      placeholder={compact ? 'Describe what you need done…' : 'Try “Investigate today’s failed payments”'}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); run() }
      }} />
    <div className={compact ? 'intent-input-footer' : 'composer-bottom'}><span><kbd>↵</kbd> run</span><button className="send-button" disabled={busy || !text.trim()} aria-label="Submit intent"><Send size={16} /></button></div>
  </form>
}

export function Overview({ submit }: { submit: (text: string) => void }) {
  const [period, setPeriod] = useState('7')
  const load = useCallback(() => workspaceService.analytics(period), [period])
  const analytics = useResource(load)
  const events = useResource(workspaceService.events)
  const workflows = useResource(intentService.listWorkflows)
  const data = analytics.data
  const metrics = [
    { title: 'Total revenue', value: data && money(data.revenue), icon: CircleDollarSign, to: '/reports' },
    { title: 'Pending orders', value: data?.pendingOrders, icon: Package, to: '/orders' },
    { title: 'Pending tasks', value: data?.pendingTasks, icon: ClipboardList, to: '/tasks' },
    { title: 'Low-stock products', value: data?.lowStock, icon: Layers3, to: '/inventory' },
  ]
  return <>
    <section className="hero-command command-hero">
      <div className="hero-orbit" aria-hidden="true"><div className="orbit orbit-one" /><div className="orbit orbit-two" /><div className="orbit orbit-three" /><div className="orbit-core"><Command size={54} strokeWidth={1.15} /></div><i /><b /></div>
      <div className="hero-copy"><div className="hero-kicker"><Sparkles size={13} /> NATURAL LANGUAGE COMMAND</div>
        <h2>What would you like to<br className="desktop-break" /> accomplish <span>today?</span></h2>
        <p>Send an objective to IntentOS to plan your next workflow.</p>
      </div>
      <Composer submit={submit} />
      <div className="suggestions"><span className="suggestions-label">SUGGESTIONS</span>{suggestions.map((item) => <button key={item} onClick={() => submit(item)}>{item}<ArrowUpRight size={12} /></button>)}</div>
    </section>
    <section className="metrics-grid" aria-label="Business metrics">{metrics.map(({ title, value, icon: Icon, to }) => <Link href={to} className="metric-card" key={title}>
      <div className="metric-top"><span>{title}</span><Icon size={16} /></div><div className="metric-unavailable"><span className="metric-dash">{value ?? '—'}</span></div>
      <div className="metric-foot">{data ? `Last ${period} days` : analytics.loading ? 'Loading…' : 'Awaiting data'}<ArrowRight size={12} /></div>
    </Link>)}</section>
    <section className="overview-grid">
      <article className="panel"><PanelHead title="Business performance" text="Revenue over time"><select className="period-select" aria-label="Analytics period" value={period} onChange={(event) => setPeriod(event.target.value)}>
        <option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option>
      </select></PanelHead>{analytics.loading || (analytics.error && !('status' in analytics.error && analytics.error.status === 503)) ? <ResourceState {...analytics} /> : <Chart name="Revenue" points={data?.revenueTrend} />}</article>
      <article className="panel"><PanelHead title="Recent activity" text="Backend-confirmed execution events"><Link className="text-action" href="/audit">Audit history <ArrowRight size={13} /></Link></PanelHead>
        {events.data?.length ? events.data.slice(0, 5).map((event) => <div className="list-record" key={event.id}><Activity size={15} /><div><strong>{event.message}</strong><p>{date(event.timestamp)} · {readable(event.status)}</p></div></div>) : <ResourceState {...events} empty="No activity yet" />}</article>
    </section>
    <section className="bottom-grid">
      <article className="panel"><PanelHead title="Recent workflows" text={data ? `${data.executions} executions${data.successRate != null ? ` · ${data.successRate}% success rate` : ''}` : 'Execution statistics will appear here'}><Link className="text-action" href="/workflows"><Workflow size={14} /> Workflow studio</Link></PanelHead>
        {workflows.data?.length ? workflows.data.slice(0, 4).map((workflow) => <Link className="list-record" key={workflow.id} href={`/workflows#${encodeURIComponent(workflow.id)}`}><Workflow size={15} />{workflow.id}<small>{readable(workflow.status)}</small></Link>) : <ResourceState {...workflows} empty="No workflows yet" />}</article>
      <article className="panel"><PanelHead title="Quick actions" /><div className="quick-action-list">
        <button onClick={() => submit(suggestions[3])}><Package size={17} /><span>Review pending orders</span><ArrowRight size={14} /></button>
        <button onClick={() => submit(suggestions[2])}><Layers3 size={17} /><span>Check inventory health</span><ArrowRight size={14} /></button>
        <button onClick={() => submit(suggestions[0])}><Activity size={17} /><span>Investigate payments</span><ArrowRight size={14} /></button>
      </div></article>
    </section>
  </>
}
