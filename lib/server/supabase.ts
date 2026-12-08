import { boundedFetch } from './bounded-fetch'
import { createServerClient } from '@supabase/ssr'
import { createClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import type { Role } from '@/lib/services'

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string, readonly requestId?: string) { super(message) }
}

export function publicConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) throw new HttpError(503, 'Supabase Auth has not been configured.')
  return { url, key }
}

export async function authClient(observeFailure?: (response: Response) => void) {
  const { url, key } = publicConfig()
  const jar = await cookies()
  return createServerClient(url, key, {
    global: { fetch: async (url, init) => {
      const response = await boundedFetch(url, init)
      if (!response.ok) observeFailure?.(response)
      return response
    } },
    cookieOptions: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' && process.env.APP_URL?.startsWith('https://') },
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (items) => {
        try { for (const { name, value, options } of items) jar.set(name, value, options) }
        catch { /* Server components are read-only. The proxy refreshes their cookies. */ }
      },
    },
  })
}

export function database() {
  const { url } = publicConfig()
  const key = process.env.SUPABASE_SECRET_KEY
  if (!key) throw new HttpError(503, 'Server database access has not been configured.')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: boundedFetch } })
}

export type Database = ReturnType<typeof database>
export type Profile = { id: string; name: string; role: Role; active: boolean; notifications: boolean; require_review: boolean }
export const sharedWorkspace = '00000000-0000-0000-0000-000000000000'
export type Actor = { db: Database; reader: Awaited<ReturnType<typeof authClient>>; profile: Profile; email: string; workspaceId: string; demo: boolean }

export async function workspaceAccess(db: Database, userId: string) {
  const { data, error } = await db.rpc('intentos_provision_demo', { actor: userId })
  if (error) {
    console.error('IntentOS workspace provisioning failed', { code: error.code || 'transport_error' })
    throw new HttpError(503, 'Your session is valid, but IntentOS could not load or provision the workspace. Retry or contact the workspace operator.', 'workspace_provisioning_failed')
  }
  return typeof data === 'string' ? data : null
}

export function dbError(error: { code?: string } | null): void {
  if (!error) return
  switch (error.code) {
    case '42501': throw new HttpError(403, 'The operation is restricted or its approval is invalid.')
    case 'P0002': case 'PGRST116': throw new HttpError(404, 'Record not found.')
    case '23505': case '23514': case '40001': throw new HttpError(409, 'The request conflicts with the current record state. Refresh and review it.')
    case '23503': case '22P02': throw new HttpError(400, 'One or more record references are invalid.')
    case '42P01': case '42703': case 'PGRST202': case 'PGRST204': case 'PGRST205': throw new HttpError(503, 'Apply the IntentOS database migrations before using this endpoint.')
    default: throw new HttpError(503, 'The database request could not be completed. Try again.')
  }
}

export async function signedIn() {
  const auth = await authClient()
  const { data, error } = await auth.auth.getUser()
  if (error && (error.status === 0 || (error.status ?? 0) >= 500)) throw new HttpError(503, 'Supabase Auth is temporarily unavailable.')
  if (!data.user) throw new HttpError(401, 'Sign in to continue.')
  return { auth, user: data.user }
}

export async function currentActor(): Promise<Actor> {
  const { auth, user } = await signedIn()
  const { data, error } = await auth.from('profiles').select('id,name,role,active,notifications,require_review').eq('id', user.id).single<Profile>()
  dbError(error)
  if (!data) throw new HttpError(503, 'Workspace profile is unavailable.')
  const db = database()
  const workspaceId = await workspaceAccess(db, user.id)
  if (!workspaceId) throw new HttpError(403, 'Your account is awaiting workspace access.')
  return { db, reader: auth, profile: data, email: user.email ?? '', workspaceId, demo: workspaceId !== sharedWorkspace }
}

export async function permitted(actor: Actor, permission: string, audit = true) {
  const { data, error } = await actor.db.rpc('intentos_can', { actor: actor.profile.id, permission })
  dbError(error)
  if (data !== true) {
    if (audit) await logAudit(actor, permission, 'denied', 'blocked')
    throw new HttpError(403, 'Your workspace role does not allow this operation.')
  }
}

export async function logAudit(actor: Actor, action: string, permission: 'allowed' | 'denied', status: string, fields = {}) {
  const { error } = await actor.db.from('audit_logs').insert({
    user_id: actor.profile.id, action, category: 'access', permission, status, ...fields,
  })
  dbError(error)
}
