'use client'

import { useState } from 'react'
import { Bell, Database, Monitor, ShieldCheck, Sparkles, UserRound } from 'lucide-react'
import { workspaceService, type Preferences, type Role } from '@/lib/services'
import { message, Notice, PanelHead, readable, ResourceState, useResource } from './shared'

const areas = [
  { name: 'Profile', icon: UserRound },
  { name: 'Appearance', icon: Monitor },
  { name: 'Notifications', icon: Bell },
  { name: 'Integrations', icon: Database },
  { name: 'AI preferences', icon: Sparkles },
  { name: 'Roles & permissions', icon: ShieldCheck },
] as const
type Area = typeof areas[number]['name']
const roles: Role[] = ['administrator', 'manager', 'employee']
const operations = ['View business records', 'Create tasks', 'Update order status', 'Approve sensitive actions', 'Manage roles']

export function Settings({ light, theme, demo }: { light: boolean; theme: (value: boolean) => void; demo: boolean }) {
  const [area, setArea] = useState<Area>('Integrations')
  return <div className="settings-layout"><nav className="settings-nav panel" aria-label="Settings sections">
    {areas.map(({ name, icon: Icon }) => <button key={name} aria-pressed={area === name} className={area === name ? 'settings-nav-active' : ''} onClick={() => setArea(name)}><Icon size={16} />{name}</button>)}
  </nav><section className="settings-main panel"><PanelHead title={area} />
    {area === 'Appearance' ? <div className="settings-body"><p>Choose an appearance for this browser.</p><div className="segment-control">
      <button aria-pressed={!light} onClick={() => theme(false)}>Dark</button><button aria-pressed={light} onClick={() => theme(true)}>Light</button>
    </div></div> : area === 'Integrations' ? <Integrations /> : area === 'Roles & permissions' ? <Permissions /> : <PreferenceSection key={area} area={area} demo={demo} />}
  </section></div>
}

function Integrations() {
  const integrations = useResource(workspaceService.integrations)
  const services = integrations.data ?? [
    { name: 'Supabase PostgreSQL', description: 'Business records and audit storage', state: undefined },
    { name: 'Supabase Auth', description: 'Workspace identities and sessions', state: undefined },
    { name: 'Gemini AI', description: 'Intent interpretation and workflow planning', state: undefined },
    { name: 'Next.js API', description: 'Authorization, execution, and verification', state: undefined },
  ]
  return <><div className="settings-body"><p>Integration status is reported by the server.</p></div>
    {services.map(({ name, description, state }) => <div className="integration-row" key={name}><div className="connection-icon"><Database size={16} /></div>
      <div><strong>{name}</strong><small>{description}</small></div><span className="not-connected-badge">{state ? readable(state) : integrations.loading ? 'Checking' : 'Status unavailable'}</span></div>)}
    {(integrations.loading || integrations.error || !services.length) && <ResourceState {...integrations} empty="Integration status unavailable" />}
  </>
}

function Permissions() {
  const permissions = useResource(workspaceService.permissions)
  const rows = permissions.data?.length ? [...new Set(permissions.data.map(({ operation }) => operation))] : operations
  return <><div className="settings-body"><p>Decisions are loaded from the workspace’s authorization policy.</p></div>
    <div className="table-scroll"><table className="record-table"><thead><tr><th>Operation</th>{roles.map((role) => <th key={role}>{readable(role)}</th>)}</tr></thead>
    <tbody>{rows.map((operation) => <tr key={operation}><th scope="row">{operation}</th>{roles.map((role) => {
      const choice = permissions.data?.find((entry) => entry.role === role && entry.operation === operation)
      return <td key={role}>{choice ? readable(choice.decision) : '—'}</td>
    })}</tr>)}</tbody></table></div>
    {!permissions.data?.length && <ResourceState {...permissions} empty="No policy loaded" />}
  </>
}

function PreferenceSection({ area, demo }: { area: 'Profile' | 'Notifications' | 'AI preferences'; demo: boolean }) {
  const resource = useResource(workspaceService.preferences)
  return resource.data ? <PreferenceForm area={area} initial={resource.data} demo={demo} /> : <ResourceState {...resource} empty="Preferences unavailable" />
}

function PreferenceForm({ area, initial, demo }: { area: 'Profile' | 'Notifications' | 'AI preferences'; initial: Preferences; demo: boolean }) {
  const [values, setValues] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [state, setState] = useState<{ success?: string; error?: string }>({})
  return <form className="settings-body form-stack" onSubmit={async (event) => {
    event.preventDefault()
    setBusy(true)
    setState({})
    try { setValues(await workspaceService.savePreferences(values)); setState({ success: 'Preferences saved.' }) }
    catch (error) { setState({ error: message(error) }) }
    finally { setBusy(false) }
  }}>
    {area === 'Profile' && <><label>Name<input required value={values.name} onChange={(event) => setValues({ ...values, name: event.target.value })} /></label><label>Email<input type="email" readOnly value={values.email} /></label></>}
    {area === 'Notifications' && <label className="check-label"><input type="checkbox" checked={values.notifications} onChange={(event) => setValues({ ...values, notifications: event.target.checked })} /> Receive workspace notifications</label>}
    {area === 'AI preferences' && demo && <p>Demo workflows require you to select Execute. Restocking affects only your synthetic inventory and tasks.</p>}
    {area === 'AI preferences' && !demo && <label className="check-label"><input type="checkbox" checked={values.requireReview} onChange={(event) => setValues({ ...values, requireReview: event.target.checked })} /> Request review before executing planned workflows</label>}
    <button className="button-primary" disabled={busy}>{busy ? 'Saving…' : 'Save preferences'}</button><Notice {...state} />
  </form>
}
