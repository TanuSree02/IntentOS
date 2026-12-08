'use client'

import { useCallback, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Plus, Search } from 'lucide-react'
import { businessDataService, recordService, workspaceService, type AuditLog, type Customer, type InventoryItem, type Order, type Report, type Task, type Transaction } from '@/lib/services'
import type { Section } from '@/lib/navigation'
import { Button } from './ui/button'
import { Chart, date, Dialog, message, money, Notice, PanelHead, Payload, readable, ResourceState, useResource } from './shared'
import { ReportControls } from './report-controls'

type Row = { id: string }
type Column<T> = { title: string; value: (item: T) => string | number; render?: (item: T) => ReactNode }
type Filter<T> = { label: string; value: (item: T) => string; options?: string[] }

function RecordTable<T extends Row>({ title, load, columns, filters = [], timestamp, detail, extra, variant = 'table', board }: {
  title: string
  load: () => Promise<T[]>
  columns: Column<T>[]
  filters?: Filter<T>[]
  timestamp?: (item: T) => string
  detail: (item: T, reload: () => void) => ReactNode
  extra?: (reload: () => void) => ReactNode
  variant?: 'table' | 'board'
  board?: (items: T[], select: (item: T) => void) => ReactNode
}) {
  const resource = useResource(load)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<T>()
  const [options, setOptions] = useState<Record<string, string>>({})
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [sort, setSort] = useState<{ index: number; direction: number }>()
  const [page, setPage] = useState(0)
  const rows = resource.data?.filter((item) => {
    if (query && !columns.some((column) => String(column.value(item)).toLowerCase().includes(query.trim().toLowerCase()))) return false
    if (filters.some((filter) => options[filter.label] && options[filter.label] !== filter.value(item))) return false
    const day = timestamp?.(item).slice(0, 10)
    return !day || ((!from || day >= from) && (!to || day <= to))
  }) ?? []
  if (sort) {
    const column = columns[sort.index]
    rows.sort((a, b) => {
      const left = column.value(a)
      const right = column.value(b)
      const difference = typeof left === 'number' && typeof right === 'number' ? left - right : String(left).localeCompare(String(right), undefined, { numeric: true })
      return difference * sort.direction
    })
  }
  const size = 10
  const pages = Math.max(1, Math.ceil(rows.length / size))
  const current = Math.min(page, pages - 1)
  const selectedItem = resource.data?.find(({ id }) => id === selected?.id) ?? selected
  return <section className="panel records-panel">
    <PanelHead title={title}>{extra?.(resource.reload)}</PanelHead>
    <div className="record-filters">
      <label className="record-search"><Search size={15} /><input aria-label={`Search ${title.toLowerCase()}`} placeholder="Search records…" value={query} onChange={(event) => { setQuery(event.target.value); setPage(0) }} /></label>
      {filters.map((filter) => {
        const values = [...new Set([...(filter.options ?? []), ...(resource.data ?? []).map(filter.value)])].filter(Boolean).sort()
        return <select key={filter.label} aria-label={filter.label} value={options[filter.label] ?? ''} onChange={(event) => { setOptions({ ...options, [filter.label]: event.target.value }); setPage(0) }}>
          <option value="">All {filter.label.toLowerCase()}</option>{values.map((value) => <option value={value} key={value}>{readable(value)}</option>)}</select>
      })}
      {timestamp && <><label className="date-filter">From<input type="date" value={from} max={to || undefined} onChange={(event) => { setFrom(event.target.value); setPage(0) }} /></label>
        <label className="date-filter">To<input type="date" value={to} min={from || undefined} onChange={(event) => { setTo(event.target.value); setPage(0) }} /></label></>}
    </div>
    {variant === 'board' && board ? <>{board(rows, setSelected)}{(!resource.data || !rows.length) && <ResourceState {...resource} empty={resource.data?.length ? 'No matching tasks' : 'No tasks available'} />}</> :
      <><div className="table-scroll"><table className="record-table"><thead><tr>
        {columns.map((column, index) => <th key={column.title} aria-sort={sort?.index === index ? sort.direction === 1 ? 'ascending' : 'descending' : undefined}><button onClick={() => setSort({ index, direction: sort?.index === index ? -sort.direction : 1 })}>
          {column.title}{sort?.index === index && (sort.direction === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</button></th>)}<th><span className="sr-only">Details</span></th>
      </tr></thead><tbody>{rows.slice(current * size, (current + 1) * size).map((item) => <tr key={item.id}>
        {columns.map((column) => <td key={column.title}>{column.render ? column.render(item) : column.value(item)}</td>)}<td><button className="text-action" aria-label={`View details for ${item.id}`} onClick={() => setSelected(item)}>Details<ChevronRight size={13} /></button></td>
      </tr>)}</tbody></table></div>
      {!rows.length && <ResourceState {...resource} empty={resource.data?.length ? 'No matching records' : 'No records available'} />}
      <div className="record-footer"><span>{resource.data ? `${rows.length} matching records` : 'Records unavailable'}</span>
        <div className="button-row"><button className="icon-button" aria-label="Previous page" disabled={current === 0} onClick={() => setPage(current - 1)}><ChevronLeft size={16} /></button>
          <span>{current + 1} / {pages}</span><button className="icon-button" aria-label="Next page" disabled={current + 1 >= pages} onClick={() => setPage(current + 1)}><ChevronRight size={16} /></button></div>
      </div></>}
    {selectedItem && <Dialog title="Record details" drawer onClose={() => setSelected(undefined)}>{detail(selectedItem, resource.reload)}</Dialog>}
  </section>
}

const column = <T,>(title: string, value: (item: T) => string | number, render?: (item: T) => ReactNode): Column<T> => ({ title, value, render })
const stamp = <T,>(value: (item: T) => string) => column('Date (UTC)', value, (item) => date(value(item)))
const currency = <T,>(title: string, value: (item: T) => number) => column(title, value, (item) => money(value(item)))
const badge = <T,>(title: string, value: (item: T) => string) => column(title, value, (item) => <span className={`record-badge badge-${value(item).toLowerCase().replace(/[^a-z]+/g, '-')}`}>{readable(value(item))}</span>)
const statuses: Task['status'][] = ['todo', 'in_progress', 'completed']

function Fields<T>({ row, columns }: { row: T; columns: Column<T>[] }) {
  return <dl className="detail-list">{columns.map((item) => <div key={item.title}><dt>{item.title}</dt><dd>{item.render ? item.render(row) : item.value(row)}</dd></div>)}</dl>
}

function Mutation({ label, action, success, children }: { label: string; action: () => Promise<unknown>; success: string; children?: ReactNode }) {
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState<{ error?: string; success?: string }>({})
  return <form className="form-stack" onSubmit={async (event) => {
    event.preventDefault()
    setBusy(true)
    setState({})
    try { await action(); setState({ success }) }
    catch (failure) { setState({ error: message(failure) }) }
    finally { setBusy(false) }
  }}>{children}<Button disabled={busy} type="submit">{busy ? 'Submitting…' : label}</Button><Notice {...state} /></form>
}

const orderColumns: Column<Order>[] = [
  column('Order ID', (row) => row.id), column('Customer', (row) => row.customerId), currency('Amount', (row) => row.amount),
  badge('Payment status', (row) => row.paymentStatus), badge('Order status', (row) => row.status), stamp((row) => row.createdAt),
]
const transactionColumns: Column<Transaction>[] = [
  column('Transaction', (row) => row.id), column('Order', (row) => row.orderId), currency('Amount', (row) => row.amount),
  column('Method', (row) => row.method), badge('Status', (row) => row.status), column('Failure reason', (row) => row.failureReason ?? '—'), stamp((row) => row.createdAt),
]
const inventoryColumns: Column<InventoryItem>[] = [
  column('Product', (row) => row.name), column('SKU', (row) => row.sku), column('Category', (row) => row.category),
  column('Stock', (row) => row.available), column('Minimum', (row) => row.minimum), currency('Price', (row) => row.unitPrice),
  badge('Stock status', (row) => row.available < row.minimum ? 'low_stock' : 'in_stock'),
]
const customerColumns: Column<Customer>[] = [
  column('Name', (row) => row.name), column('Email', (row) => row.email), column('Orders', (row) => row.orderCount),
  currency('Total spend', (row) => row.totalSpend), badge('Status', (row) => row.status), stamp((row) => row.createdAt),
]
const taskColumns: Column<Task>[] = [
  column('Task', (row) => row.title), badge('Status', (row) => row.status), badge('Priority', (row) => row.priority),
  column('Assignee', (row) => row.assigneeId ?? 'Unassigned'), column('Deadline', (row) => row.dueAt?.slice(0, 10) ?? '—'),
  column('Source', (row) => row.source === 'ai' ? 'AI-generated' : 'Manual'),
]
const auditColumns: Column<AuditLog>[] = [
  stamp((row) => row.timestamp), column('User', (row) => row.userId), column('Workflow', (row) => row.workflowId ?? '—'),
  column('Action', (row) => row.action), column('Category', (row) => row.category), badge('Permission', (row) => row.permission), badge('Status', (row) => row.status),
]
const reportColumns: Column<Report>[] = [
  column('Report', (row) => row.title), badge('Status', (row) => row.status), column('Format', (row) => row.format.toUpperCase()), stamp((row) => row.createdAt),
]
const loadAnalytics = () => workspaceService.analytics('30')

export function Records({ section }: { section: Exclude<Section, '' | 'intent' | 'workflows' | 'settings'> }) {
  switch (section) {
    case 'orders': return <RecordTable title="Orders" load={businessDataService.getOrders} columns={orderColumns}
      filters={[{ label: 'Order statuses', value: (row) => row.status, options: ['pending', 'processing', 'shipped', 'delivered', 'cancelled'] }, { label: 'Payment statuses', value: (row) => row.paymentStatus, options: ['pending', 'paid', 'failed', 'refunded'] }]}
      timestamp={(row) => row.createdAt} detail={(row, reload) => <OrderDetails key={row.id} row={row} reload={reload} />} />
    case 'transactions': return <><PaymentAnalytics /><RecordTable title="Payment records" load={businessDataService.getTransactions} columns={transactionColumns}
      filters={[{ label: 'Payment statuses', value: (row) => row.status, options: ['pending', 'completed', 'failed', 'refunded'] }]} timestamp={(row) => row.createdAt}
      detail={(row) => <><Fields row={row} columns={transactionColumns} /><p>Customer {row.customerId}</p></>} /></>
    case 'inventory': return <RecordTable title="Stock records" load={businessDataService.getInventory} columns={inventoryColumns}
      filters={[{ label: 'Categories', value: (row) => row.category }, { label: 'Stock statuses', value: (row) => row.available < row.minimum ? 'low_stock' : 'in_stock', options: ['low_stock', 'in_stock'] }]}
      detail={(row, reload) => <><Fields row={row} columns={inventoryColumns} /><Mutation label="Create restocking task" success="Restocking task created." action={async () => { await recordService.restock(row.id); reload() }} /></>} />
    case 'customers': return <RecordTable title="Customer directory" load={businessDataService.getCustomers} columns={customerColumns}
      filters={[{ label: 'Customer statuses', value: (row) => row.status, options: ['active', 'inactive'] }]} detail={(row) => <CustomerDetails row={row} />} />
    case 'tasks': return <Tasks />
    case 'reports': return <Reports />
    case 'audit': return <RecordTable title="Execution audit log" load={businessDataService.getAuditHistory} columns={auditColumns} timestamp={(row) => row.timestamp}
      filters={[{ label: 'Permission decisions', value: (row) => row.permission, options: ['allowed', 'denied', 'approval_required', 'pending'] }, { label: 'Execution statuses', value: (row) => row.status, options: ['completed', 'failed', 'blocked', 'cancelled'] }]}
      detail={(row) => <><Fields row={row} columns={auditColumns} /><h4>Before</h4><Payload value={row.before} /><h4>After</h4><Payload value={row.after} /><h4>Verification</h4><Payload value={row.verification} /><Notice error={row.error} /></>} />
  }
}

function OrderDetails({ row, reload }: { row: Order; reload: () => void }) {
  const [status, setStatus] = useState(row.status)
  const options = [...new Set([row.status, 'pending', 'processing', 'shipped', 'delivered', 'cancelled'])]
  return <><Fields row={row} columns={orderColumns} /><h4>Products</h4><p>{row.productNames.join(', ') || 'No products returned.'}</p>
    <Mutation label="Update order status" success="Order status updated." action={async () => { await recordService.updateOrder(row.id, status, row.status); reload() }}>
      <label>Order status<select value={status} onChange={(event) => setStatus(event.target.value)}>{options.map((option) => <option key={option} value={option}>{readable(option)}</option>)}</select></label>
    </Mutation></>
}

function CustomerDetails({ row }: { row: Customer }) {
  const load = useCallback(() => recordService.customerActivity(row.id), [row.id])
  const history = useResource(load)
  const [tab, setTab] = useState<'orders' | 'transactions'>('orders')
  return <><Fields row={row} columns={customerColumns} /><div className="segment-control">
    {(['orders', 'transactions'] as const).map((item) => <button key={item} aria-pressed={tab === item} onClick={() => setTab(item)}>{readable(item)}</button>)}</div>
    {history.data?.[tab].length ? history.data[tab].map((item) => <div className="list-record" key={item.id}><div><strong>{item.id}</strong><p>{money(item.amount)} · {readable(item.status)} · {date(item.createdAt)}</p></div></div>) : <ResourceState {...history} empty={`No ${tab} recorded`} />}</>
}

function PaymentAnalytics() {
  const resource = useResource(loadAnalytics)
  return <section className="panel"><PanelHead title="Payment failure trend" text="Last 30 days" />
    {resource.loading ? <ResourceState {...resource} /> : <Chart name="Failed payments" points={resource.data?.paymentFailures} />}</section>
}

function Tasks() {
  const [view, setView] = useState<'board' | 'table'>('board')
  const [create, setCreate] = useState(false)
  return <RecordTable title="Task queue" load={businessDataService.getTasks} columns={taskColumns} variant={view}
    filters={[{ label: 'Statuses', value: (row) => row.status, options: statuses }, { label: 'Priorities', value: (row) => row.priority, options: ['low', 'medium', 'high'] }, { label: 'Sources', value: (row) => row.source, options: ['manual', 'ai'] }]}
    extra={(reload) => <div className="button-row"><div className="segment-control"><button aria-pressed={view === 'board'} onClick={() => setView('board')}>Board</button><button aria-pressed={view === 'table'} onClick={() => setView('table')}>Table</button></div>
      <button className="button-primary" onClick={() => setCreate(true)}><Plus size={14} /> New task</button>
      {create && <Dialog title="New task" onClose={() => setCreate(false)}><TaskForm reload={reload} close={() => setCreate(false)} /></Dialog>}</div>}
    board={(items, select) => <div className="task-columns record-board">{statuses.map((status) => <section className="panel task-column" key={status}><div className="task-column-head"><strong>{status === 'todo' ? 'To do' : readable(status)}</strong></div>
      {items.filter((item) => item.status === status).map((item) => <button className="task-card" key={item.id} onClick={() => select(item)}><strong>{item.title}</strong><span>{readable(item.priority)} · {item.source === 'ai' ? 'AI-generated' : 'Manual'}</span><span>{item.dueAt?.slice(0, 10) ?? 'No deadline'}</span></button>)}
      {!items.some((item) => item.status === status) && <div className="task-column-empty">No tasks</div>}</section>)}</div>}
    detail={(row, reload) => <TaskDetails key={row.id} row={row} reload={reload} />} />
}

function TaskForm({ reload, close }: { reload: () => void; close: () => void }) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [priority, setPriority] = useState<Task['priority']>('medium')
  const [dueAt, setDueAt] = useState('')
  const [assigneeId, setAssigneeId] = useState('')
  return <Mutation label="Create task" success="Task created." action={async () => {
    if (!title.trim()) throw new Error('Enter a task title.')
    await recordService.createTask({ title: title.trim(), description, priority, status: 'todo', dueAt: dueAt || undefined, assigneeId: assigneeId.trim() || undefined })
    reload()
    close()
  }}><label>Title<input required value={title} onChange={(event) => setTitle(event.target.value)} /></label>
    <label>Description<textarea value={description} onChange={(event) => setDescription(event.target.value)} /></label>
    <label>Priority<select value={priority} onChange={(event) => setPriority(event.target.value as Task['priority'])}>{['low', 'medium', 'high'].map((option) => <option key={option} value={option}>{readable(option)}</option>)}</select></label>
    <label>Deadline<input type="date" value={dueAt} onChange={(event) => setDueAt(event.target.value)} /></label>
    <label>Assignee ID<input value={assigneeId} onChange={(event) => setAssigneeId(event.target.value)} /></label></Mutation>
}

function TaskDetails({ row, reload }: { row: Task; reload: () => void }) {
  const [status, setStatus] = useState(row.status)
  return <><Fields row={row} columns={taskColumns} /><p>{row.description}</p><Mutation label="Update task status" success="Task status updated." action={async () => { await recordService.updateTask(row.id, status); reload() }}>
    <label>Status<select value={status} onChange={(event) => setStatus(event.target.value as Task['status'])}>{statuses.map((item) => <option key={item} value={item}>{item === 'todo' ? 'To do' : readable(item)}</option>)}</select></label>
  </Mutation></>
}

function Reports() {
  const [period, setPeriod] = useState('30')
  const [format, setFormat] = useState<Report['format']>('pdf')
  const [generate, setGenerate] = useState(false)
  const load = useCallback(() => workspaceService.analytics(period), [period])
  const analytics = useResource(load)
  const data = analytics.data
  return <>
    <section className="panel"><PanelHead title="Performance analytics"><select className="period-select" aria-label="Report period" value={period} onChange={(event) => setPeriod(event.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select></PanelHead>
      <div className="studio-stats analytics-grid">{[['Revenue', data && money(data.revenue)], ['Orders', data?.orders], ['Workflow success rate', data?.successRate != null ? `${data.successRate}%` : undefined], ['Average execution time', data?.averageDurationMs != null ? `${data.averageDurationMs} ms` : undefined]].map(([label, value]) => <div key={label} className="panel studio-stat"><span>{label}</span><strong>{value ?? '—'}</strong></div>)}</div>
      {analytics.loading ? <ResourceState {...analytics} /> : <div className="analytics-grid chart-panels">
        {[
          { name: 'Sales trend', points: data?.revenueTrend },
          { name: 'Payment failures', points: data?.paymentFailures },
          { name: 'Low-stock products', points: data?.stockTrend },
          { name: 'Navigation efficiency', points: data?.efficiency, comparison: 'Intent interactions' },
        ].map(({ name, points, comparison }) => <div className="panel" key={name}><PanelHead title={name} text={comparison ? 'Business page visits and accepted intent submissions by day' : undefined} /><Chart name={comparison ? 'Manual interactions' : name} points={points} comparison={comparison} /></div>)}
      </div>}
      {analytics.error && <Notice error={analytics.error.message} />}
    </section>
    <RecordTable title="Report history" load={businessDataService.getReports} columns={reportColumns} detail={(row) => <><Fields row={row} columns={reportColumns} /><ReportControls report={row} /></>}
      extra={(reload) => <><button className="button-primary" onClick={() => setGenerate(true)}><Plus size={14} /> Generate report</button>
        {generate && <Dialog title="Generate a report" onClose={() => setGenerate(false)}><Mutation label="Request report" success="Report request recorded." action={async () => { await businessDataService.generateReport({ period, format }); reload() }}>
          <label>Period<select value={period} onChange={(event) => setPeriod(event.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option></select></label>
          <label>Format<select value={format} onChange={(event) => setFormat(event.target.value as Report['format'])}><option value="pdf">PDF</option><option value="csv">CSV</option></select></label>
        </Mutation></Dialog>}</>} />
  </>
}
