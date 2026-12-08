import { z } from 'zod'
import { authClient, database, HttpError, sharedWorkspace, signedIn, workspaceAccess, type Profile } from './supabase'

const credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) })
export const siteUrl = () => {
  const url = process.env.APP_URL
  if (!url) throw new HttpError(503, 'Set APP_URL to enable email confirmation and password recovery.')
  return url.replace(/\/$/, '')
}

function authFailure(error: { status?: number; code?: string }) {
  if (error.status === 429) throw new HttpError(429, 'Too many authentication requests. Try again shortly.')
  if ((error.status ?? 0) >= 500 || error.status === 0) throw new HttpError(503, 'Supabase Auth is temporarily unavailable.')
  const notes: Record<string, string> = {
    email_not_confirmed: 'Confirm your email before signing in.',
    weak_password: 'Choose a stronger password.',
    same_password: 'Choose a different password.',
  }
  throw new HttpError(400, notes[error.code ?? ''] ?? 'Authentication failed. Check your credentials and try again.')
}

async function userProfile(auth: Awaited<ReturnType<typeof authClient>>, id: string, email?: string) {
  const { data } = await auth.from('profiles').select('id,name,role,active').eq('id', id).single<Pick<Profile, 'id' | 'name' | 'role' | 'active'>>()
  if (!data) throw new HttpError(503, 'Workspace profile unavailable. Check that database migrations are applied.')
  const workspace = await workspaceAccess(database(), id)
  return { ...data, active: workspace !== null, demo: workspace !== null && workspace !== sharedWorkspace, email: email ?? '' }
}

export async function authRequest(action: string, method: string, body: unknown) {
  const auth = await authClient()
  if (action === 'session' && method === 'GET') {
    const { data, error } = await auth.auth.getUser()
    if (error && (error.status === 0 || (error.status ?? 0) >= 500)) authFailure(error)
    return data.user ? userProfile(auth, data.user.id, data.user.email) : null
  }
  if (method !== 'POST') throw new HttpError(405, 'Method not allowed.')
  if (action === 'login') {
    const { data, error } = await auth.auth.signInWithPassword(credentials.parse(body))
    if (error) authFailure(error)
    if (!data.user) throw new HttpError(401, 'Sign-in failed.')
    return { user: await userProfile(auth, data.user.id, data.user.email) }
  }
  if (action === 'register') {
    const { email, password } = credentials.extend({ password: z.string().min(8).max(128) }).parse(body)
    const { data, error } = await auth.auth.signUp({ email, password, options: { emailRedirectTo: `${siteUrl()}/auth/callback` } })
    if (error) authFailure(error)
    return data.session && data.user ? { user: await userProfile(auth, data.user.id, data.user.email) } : { confirmationRequired: true }
  }
  if (action === 'logout') {
    const { error } = await auth.auth.signOut({ scope: 'local' })
    if (error) authFailure(error)
    return { signedOut: true }
  }
  if (action === 'reset-password') {
    const { email } = z.object({ email: z.email().max(254) }).parse(body)
    const { error } = await auth.auth.resetPasswordForEmail(email, { redirectTo: `${siteUrl()}/auth/callback?recovery=1` })
    if (error) authFailure(error)
    return { accepted: true }
  }
  if (action === 'update-password') {
    await signedIn()
    const { password } = z.object({ password: z.string().min(8).max(128) }).parse(body)
    const { error } = await auth.auth.updateUser({ password })
    if (error) authFailure(error)
    await auth.auth.signOut({ scope: 'local' })
    return { updated: true }
  }
  throw new HttpError(404, 'Authentication endpoint not found.')
}
