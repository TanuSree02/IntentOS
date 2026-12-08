import { z } from 'zod'
import { fitsPasswordLimit, passwordLengthMessage } from '../password-policy'
import { classifyAuthFailure } from './auth-errors'
import { authClient, database, dbError, HttpError, sharedWorkspace, signedIn, workspaceAccess, type Profile } from './supabase'

const newPassword = z.string().min(8).refine(fitsPasswordLimit, passwordLengthMessage)
const credentials = z.object({ email: z.email().max(254), password: z.string().min(1).max(128) })
export const siteUrl = () => {
  const url = process.env.APP_URL
  if (!url) throw new HttpError(503, 'Set APP_URL to enable email confirmation and password recovery.')
  try {
    const origin = new URL(url)
    if (origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash ||
        (origin.protocol !== 'https:' && !(origin.protocol === 'http:' && ['localhost','127.0.0.1'].includes(origin.hostname)))) {
      throw new Error('Invalid site origin')
    }
    return origin.origin
  } catch {
    throw new HttpError(503, 'APP_URL must be the exact site origin. Check the deployment settings.', 'invalid_app_url')
  }
}

async function demoAccessRequest(db: ReturnType<typeof database>, actor: string, submit: boolean) {
  const { data, error } = await db.rpc('intentos_demo_access_request', { actor, submit })
  if (error?.code === 'PGRST202') {
    if (!submit) return 'setup_pending'
    throw new HttpError(503, 'Demo access requests are not configured. Ask the operator to apply migration 005.', 'demo_requests_unavailable')
  }
  dbError(error)
  return z.enum(['requestable','requested','restricted','verify_email']).parse(data)
}

async function userProfile(auth: Awaited<ReturnType<typeof authClient>>, id: string, email?: string) {
  const { data } = await auth.from('profiles').select('id,name,role,active').eq('id', id).single<Pick<Profile, 'id' | 'name' | 'role' | 'active'>>()
  if (!data) throw new HttpError(503, 'Workspace profile unavailable. Check that database migrations are applied.')
  const db = database()
  const workspace = await workspaceAccess(db, id)
  const access = workspace ? 'ready' : await demoAccessRequest(db,id,false)
  return { ...data, access, active: workspace !== null, demo: workspace !== null && workspace !== sharedWorkspace, email: email ?? '' }
}

export async function authRequest(action: string, method: string, body: unknown) {
  let upstreamRequestId: string | undefined
  const auth = await authClient((response) => {
    const id = response.headers.get('sb-request-id') ?? response.headers.get('x-request-id')
    if (id && /^[a-zA-Z0-9_-]{1,100}$/.test(id)) upstreamRequestId=id
  })
  const authFailure = (error: Parameters<typeof classifyAuthFailure>[0]): never => {
    const failure=classifyAuthFailure(error)
    console.warn('IntentOS authentication provider returned an error', {
      action, status: error.status, category: failure.code, requestId: upstreamRequestId,
    })
    throw new HttpError(failure.status, failure.message, failure.code, upstreamRequestId)
  }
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
    const { email, password } = credentials.extend({ password: newPassword }).parse(body)
    const { data, error } = await auth.auth.signUp({ email, password, options: { emailRedirectTo: `${siteUrl()}/auth/callback` } })
    if (error) authFailure(error)
    return data.session && data.user ? { user: await userProfile(auth, data.user.id, data.user.email) } : { confirmationRequired: true }
  }
  if (action === 'resend-confirmation') {
    const { email } = z.object({ email: z.email().max(254) }).parse(body)
    const { error } = await auth.auth.resend({ type:'signup', email, options:{ emailRedirectTo:`${siteUrl()}/auth/callback` } })
    if (error && !['user_not_found','user_already_exists','email_already_confirmed'].includes(error.code ?? '')) authFailure(error)
    return { accepted:true }
  }
  if (action === 'request-demo-access') {
    const { user }=await signedIn()
    const access=await demoAccessRequest(database(),user.id,true)
    if (access!=='requested') throw new HttpError(403,'This account cannot request demo access. Contact the workspace operator.')
    return { access }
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
    const { password } = z.object({ password: newPassword }).parse(body)
    const { error } = await auth.auth.updateUser({ password })
    if (error) authFailure(error)
    await auth.auth.signOut({ scope: 'local' })
    return { updated: true }
  }
  throw new HttpError(404, 'Authentication endpoint not found.')
}
