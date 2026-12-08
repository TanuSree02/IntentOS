'use client'

import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowRight, Bell, ChevronRight, Command, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Sparkles, Sun, UserRound } from 'lucide-react'
import { motion, useReducedMotion } from 'framer-motion'
import { sections, suggestions } from '@/lib/navigation'
import { intentService, workspaceService, type ApprovalRequest, type WorkspaceAccess } from '@/lib/services'
import { date, Dialog, message, Notice, Payload, ResourceState, useResource } from './shared'
import { Overview } from './overview'
import { IntentCenter, WorkflowStudio } from './workflow'
import { Records } from './records'
import { Settings } from './settings'

const groups = ['Workspace', 'Operations', 'Intelligence', 'System']

export function Workspace({ children }: { children: ReactNode }) {
  const path = usePathname()
  const router = useRouter()
  const current = sections.find(({ slug }) => path === `/${slug}`)
  const [collapsed, setCollapsed] = useState(false)
  const [mobile, setMobile] = useState(false)
  const [light, setLight] = useState(false)
  const [overlay, setOverlay] = useState<'palette' | 'profile' | 'notifications'>()
  const [draft, setDraft] = useState<{ text: string }>()
  const session = useResource(workspaceService.session)
  const [sessionError, setSessionError] = useState('')
  const reduceMotion = useReducedMotion()
  const observedRoute = useRef<string | undefined>(undefined)

  useEffect(() => { setLight(localStorage.getItem('intentos-theme') === 'light') }, [])
  function theme(value: boolean) {
    setLight(value)
    localStorage.setItem('intentos-theme', value ? 'light' : 'dark')
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOverlay((value) => value === 'palette' ? undefined : 'palette')
      }
      if (event.key === 'Escape') setMobile(false)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])

  useEffect(() => {
    if (!current || observedRoute.current === current.slug) return
    observedRoute.current = current.slug
    if (!['orders', 'transactions', 'inventory', 'customers', 'tasks', 'reports'].includes(current.slug)) return
    void workspaceService.trackInteraction('manual', current.slug).catch(() => {})
  }, [current])

  function send(text: string) {
    setDraft({ text })
    setOverlay(undefined)
    router.push('/intent')
  }

  if (!current) return children
  return <div className={`app-shell ${light ? 'theme-light' : 'theme-dark'}`}>
    {children}
    <aside className={`sidebar ${collapsed ? 'sidebar-collapsed' : ''} ${mobile ? 'sidebar-mobile-open' : ''}`}>
      <div className="brand-row"><Link href="/" className="brand-mark" aria-label="IntentOS overview"><Command size={18} /></Link><Link href="/" className="brand-name">Intent<span>OS</span></Link>
        <button className="icon-button collapse-button" aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} onClick={() => setCollapsed(!collapsed)}>{collapsed ? <PanelLeftOpen size={16} /> : <PanelLeftClose size={16} />}</button></div>
      <div className="workspace-switch"><span className="workspace-avatar"><Sparkles size={13} /></span><span className="workspace-name">{session.data?.demo ? 'Demo workspace' : 'Operations workspace'}</span></div>
      <nav className="side-nav" aria-label="Main navigation">{groups.map((group) => <div className="nav-group" key={group}>
        <div className="nav-label">{group.toUpperCase()}</div>
        {sections.filter((section) => section.group === group).map(({ slug, icon: Icon, label }) => <Link key={slug} href={`/${slug}`}
          title={label} aria-current={current.slug === slug ? 'page' : undefined} aria-label={label}
          className={`nav-item ${current.slug === slug ? 'nav-item-active' : ''}`} onClick={() => setMobile(false)}><Icon size={17} /><span>{label}</span></Link>)}
      </div>)}</nav>
      <div className="sidebar-bottom"><div className="bottom-rule" /><button className="nav-item" onClick={() => theme(!light)} aria-label="Toggle appearance">{light ? <Moon size={17} /> : <Sun size={17} />}<span>{light ? 'Dark appearance' : 'Light appearance'}</span></button>
      <button className="profile-row" onClick={() => setOverlay('profile')} aria-label="Account menu"><span className="profile-avatar"><UserRound size={15} /></span><span className="profile-copy">{session.data?.name ?? 'Account'}<small>{session.data?.email ?? 'Sign-in options'}</small></span></button></div>
    </aside>
    {mobile && <button className="mobile-backdrop" aria-label="Close navigation" onClick={() => setMobile(false)} />}
    <main className="main-area" id="main-content">
      <header className="topbar"><div className="topbar-left"><button className="icon-button mobile-menu" aria-label="Open navigation" aria-expanded={mobile} onClick={() => setMobile(!mobile)}><Menu size={18} /></button>
        <div className="breadcrumbs"><Link href="/">Workspace</Link><ChevronRight size={13} /><strong>{current.label}</strong></div></div>
        <div className="topbar-actions"><button className="global-search" onClick={() => setOverlay('palette')} aria-label="Open command palette"><Search size={16} /><span>Search or run a command</span><kbd>⌘ / Ctrl K</kbd></button>
          <button className="top-icon-button" aria-label="Notifications" onClick={() => setOverlay('notifications')}><Bell size={17} /></button>
          <button className="top-profile" aria-label="Account menu" onClick={() => setOverlay('profile')}><span><UserRound size={15} /></span></button></div>
      </header>
      <div className="page-scroll"><motion.div key={current.slug} className="page-wrap" initial={reduceMotion ? false : { opacity: .9, y: 5 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: .16 }}>
        <div className="page-title-row"><div><h1>{current.label}</h1><p>{current.description}</p></div>
          {current.slug === '' && <Link className="button-outline" href="/intent"><Sparkles size={15} /> Open command center <ArrowRight size={14} /></Link>}</div>
        {session.error ? <section className="panel settings-body"><h2>Workspace could not load</h2><Notice error={session.error.message} />
          <button className="button-outline" onClick={session.reload}>Retry workspace check</button></section> :
        session.data?.active === false ? <PendingWorkspace access={session.data.access} reload={session.reload} /> :
        current.slug === '' ? <Overview submit={send} /> : current.slug === 'intent' ? <IntentCenter draft={draft} consume={() => setDraft(undefined)} /> :
          current.slug === 'workflows' ? <WorkflowStudio /> : current.slug === 'settings' ? <Settings light={light} theme={theme} demo={session.data?.demo === true} /> : <Records key={current.slug} section={current.slug} />}
      </motion.div></div>
    </main>
    {overlay === 'palette' && <Palette close={() => setOverlay(undefined)} send={send} />}
    {overlay === 'notifications' && <Notifications reviewer={session.data?.active === true && session.data.role !== 'employee'} close={() => setOverlay(undefined)} />}
    {overlay === 'profile' && <Dialog title="Account" onClose={() => setOverlay(undefined)}>
      {session.data ? <><p>{session.data.name} · {session.data.email}</p><button className="button-outline" onClick={async () => {
        try { if ((await workspaceService.signOut()).signedOut) { session.reload(); setOverlay(undefined); router.refresh() } else setSessionError('Sign-out was not confirmed.') }
        catch (error) { setSessionError(message(error)) }
      }}>Sign out</button></> : <div className="button-row"><Link className="button-primary" href="/login">Sign in</Link><Link className="button-outline" href="/register">Create account</Link></div>}
      <Notice error={sessionError} />
    </Dialog>}
  </div>
}

function PendingWorkspace({ access, reload }: { access?: WorkspaceAccess; reload: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [requested, setRequested] = useState(false)
  const pending = requested || access === 'requested'

  async function requestAccess() {
    setBusy(true)
    setError('')
    try {
      await workspaceService.requestDemoAccess()
      setRequested(true)
    } catch (failure) { setError(message(failure)) }
    finally { setBusy(false) }
  }

  return <section className="panel settings-body">
    <h2>Workspace access pending</h2>
    <p>{access === 'verify_email' ? 'Confirm your email before requesting a workspace.' :
      pending ? 'Your demo access request is waiting for operator review.' :
      access === 'setup_pending' ? 'Demo access requests are being set up. Contact the workspace operator or check again later.' :
      access === 'requestable' ? 'Request a personal demo workspace with synthetic business records.' :
      'Contact the workspace operator to review access for this account.'}</p>
    <Notice error={error} />
    <div className="button-row">
      {access === 'requestable' && !pending && <button className="button-primary" onClick={() => void requestAccess()} disabled={busy}>{busy ? 'Submitting…' : 'Request demo access'}</button>}
      <button className="button-outline" onClick={reload}>Check access again</button>
    </div>
  </section>
}

function Notifications({ close, reviewer }: { close: () => void; reviewer: boolean }) {
  const resource = useResource(workspaceService.notifications)
  const [tab, setTab] = useState<'activity' | 'approvals'>('activity')
  return <Dialog title="Notifications" onClose={close}>
    {reviewer && <div className="segment-control">
      <button aria-pressed={tab === 'activity'} onClick={() => setTab('activity')}>Activity</button>
      <button aria-pressed={tab === 'approvals'} onClick={() => setTab('approvals')}>Pending approvals</button>
    </div>}
    {tab === 'approvals' ? <Approvals /> :
      resource.data?.length ? resource.data.map((item) => <article className="list-record" key={item.id}><div><strong>{item.title}</strong><p>{item.message}</p></div></article>) :
        <ResourceState {...resource} empty="No notifications" />}
  </Dialog>
}

function Approvals() {
  const resource = useResource(intentService.listApprovals)
  const [selected, setSelected] = useState<ApprovalRequest>()
  const [feedback, setFeedback] = useState<{error?: string; success?: string}>({})
  const [busy, setBusy] = useState(false)
  async function decide(accept: boolean, item: ApprovalRequest) {
    setBusy(true)
    setFeedback({})
    try {
      if (accept) await intentService.approveAction(item.id)
      else await intentService.rejectAction(item.id)
      setSelected(undefined)
      setFeedback({success: accept ? 'Approved. The workflow owner can continue execution.' : 'Rejected. The action cannot execute.'})
      resource.reload()
    } catch (error) { setFeedback({error: message(error)}) }
    finally { setBusy(false) }
  }
  return <>
    {selected ? <article>
      <h3>{selected.action}</h3>
      <p>{selected.reason}{selected.expiresAt ? ` Expires ${date(selected.expiresAt)} UTC.` : ''}</p>
      <h4>Affected records</h4><Payload value={selected.affectedRecords} />
      <h4>Proposed changes</h4><Payload value={selected.expectedChanges} />
      <div className="button-row">
        <button className="button-primary" disabled={busy} onClick={() => void decide(true, selected)}>Approve</button>
        <button className="button-outline" disabled={busy} onClick={() => void decide(false, selected)}>Reject</button>
        <button className="button-outline" disabled={busy} onClick={() => setSelected(undefined)}>Back</button>
      </div>
    </article> : resource.data?.length ? resource.data.map((item) => <button className="list-record" key={item.id} onClick={() => setSelected(item)}>{item.action} · {item.affectedRecords.length} records</button>) :
      <ResourceState {...resource} empty="No pending approvals" />}
    <Notice {...feedback} />
  </>
}

function Palette({ close, send }: { close: () => void; send: (text: string) => void }) {
  const router = useRouter()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const search = query.trim().toLowerCase()
  const choices = [
    ...(search ? [{ label: `Run “${query.trim()}”`, icon: Sparkles, action: () => send(query.trim()) }] : []),
    ...sections.filter(({ label }) => label.toLowerCase().includes(search)).map(({ label, icon, slug }) => ({ label, icon, action: () => { close(); router.push(`/${slug}`) } })),
    ...(!search ? suggestions.map((label) => ({ label, icon: Sparkles, action: () => send(label) })) : []),
  ]
  return <Dialog title="Command palette" onClose={close}>
    <div className="palette-input-wrap"><Search size={18} /><input autoFocus aria-label="Search pages or enter a command" placeholder="Search pages or enter a command…" value={query} onChange={(event) => { setQuery(event.target.value); setActive(0) }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const next = (active + (event.key === 'ArrowDown' ? 1 : choices.length - 1)) % choices.length
          setActive(next)
          document.getElementById(`palette-choice-${next}`)?.scrollIntoView({ block: 'nearest' })
        }
        if (event.key === 'Enter') choices[active]?.action()
      }} /><kbd>Esc</kbd></div>
    <div className="palette-list">{choices.map(({ label, icon: Icon, action }, index) => <button id={`palette-choice-${index}`} key={label} className={`palette-item ${active === index ? 'highlighted' : ''}`} onClick={action} onMouseEnter={() => setActive(index)}><Icon size={16} /><span>{label}</span><ArrowRight size={14} /></button>)}</div>
  </Dialog>
}
