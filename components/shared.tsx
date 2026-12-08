'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertCircle, Database, LoaderCircle, X, type LucideIcon } from 'lucide-react'
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { ApiError, type Trend } from '@/lib/services'

export function useResource<T>(load: () => Promise<T>) {
  const [state, setState] = useState<{ data?: T; error?: Error; loading: boolean }>({ loading: true })
  const [revision, setRevision] = useState(0)
  const reload = useCallback(() => setRevision((value) => value + 1), [])
  useEffect(() => {
    let active = true
    setState({ loading: true })
    load().then(
      (data) => { if (active) setState({ data, loading: false }) },
      (error: Error) => { if (active) setState({ error, loading: false }) },
    )
    return () => { active = false }
  }, [load, revision])
  return { ...state, reload }
}

export const readable = (value: string) => value.replaceAll('_', ' ').replace(/^./, (letter) => letter.toUpperCase())
export const money = (value: number) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value)
export const date = (value: string) => new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(new Date(value))
export const message = (error: unknown) => error instanceof Error ? error.message : 'The request did not return a response.'

export function Empty({ title, text, icon: Icon = Database, children }: { title: string; text?: string; icon?: LucideIcon; children?: ReactNode }) {
  return <div className="empty-state"><span className="empty-symbol"><Icon size={19} /></span><strong>{title}</strong>{text && <p>{text}</p>}{children}</div>
}

export function ResourceState({ error, loading, reload, empty = 'No records yet' }: { error?: Error; loading?: boolean; reload?: () => void; empty?: string }) {
  if (loading) return <div className="empty-state" role="status"><LoaderCircle className="spin" size={20} /> Loading…</div>
  const disconnected = error instanceof ApiError && [503, 501].includes(error.status)
  return <Empty title={disconnected ? empty : error ? 'Data unavailable' : empty}
    text={disconnected ? 'Connect a backend to load this data.' : error?.message} icon={error && !disconnected ? AlertCircle : Database}>
    {error && reload && <button className="button-outline" onClick={reload}>Retry</button>}
  </Empty>
}

export function PanelHead({ title, text, children }: { title: string; text?: string; children?: ReactNode }) {
  return <div className="panel-heading"><div><h3>{title}</h3>{text && <p>{text}</p>}</div>{children}</div>
}

export function Dialog({ title, children, onClose, drawer = false, wide = false }: { title: string; children: ReactNode; onClose: () => void; drawer?: boolean; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])
  return <dialog ref={ref} className={`native-dialog ${drawer ? 'drawer' : ''} ${wide ? 'wide-dialog' : ''}`} aria-label={title}
    onCancel={(event) => { event.preventDefault(); onClose() }}
    onClick={(event) => { if (event.target === event.currentTarget) {
      const bounds = event.currentTarget.getBoundingClientRect()
      if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) onClose()
    } }}>
    <div className="dialog-heading"><h2>{title}</h2><button className="icon-button" aria-label="Close" onClick={onClose}><X size={17} /></button></div>
    <div className="dialog-body">{children}</div>
  </dialog>
}

export function Chart({ points, name, comparison }: { points?: Trend[]; name: string; comparison?: string }) {
  return <div className={`series-chart ${points?.length ? '' : 'chart-grid'}`}>
    {points?.length ? <ResponsiveContainer width="100%" height="100%"><AreaChart data={points} margin={{ left: 0, right: 15, top: 12 }}>
      <CartesianGrid stroke="var(--line)" vertical={false} strokeDasharray="4 5" />
      <XAxis dataKey="label" tick={{ fill: 'var(--muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
      <YAxis tick={{ fill: 'var(--muted)', fontSize: 10 }} axisLine={false} tickLine={false} width={44} />
      <Tooltip contentStyle={{ background: 'var(--panel)', borderColor: 'var(--line)', color: 'var(--text)' }} />
      <Area name={name} dataKey="value" stroke="var(--violet)" fill="var(--violet-dim)" strokeWidth={2} />
      {comparison && <Area name={comparison} dataKey="comparison" stroke="var(--blue)" fill="transparent" strokeWidth={2} />}
    </AreaChart></ResponsiveContainer> : <Empty title="Awaiting data" text="This chart will populate from connected sources." />}
  </div>
}

export function Payload({ value }: { value: unknown }) {
  return value == null ? <p className="muted">No value returned.</p> : <pre className="payload">{typeof value === 'string' ? value : JSON.stringify(value, null, 2)}</pre>
}

export function Notice({ error, success }: { error?: string; success?: string }) {
  return error ? <p role="alert" className="inline-notice error"><AlertCircle size={15} />{error}</p> :
    success ? <p role="status" className="inline-notice success">{success}</p> : null
}
