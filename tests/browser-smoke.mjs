import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { chromium } from 'playwright-core'

const actor = {
  id: '77777777-7777-4777-8777-777777777777',
  aud: 'authenticated', role: 'authenticated', email: 'test@example.invalid',
  app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString(),
}
const bearer = [
  Buffer.from('{"alg":"HS256","typ":"JWT"}').toString('base64url'),
  Buffer.from(JSON.stringify({ sub: actor.id, exp: Math.floor(Date.now() / 1000) + 3600, aud: actor.aud, role: actor.role })).toString('base64url'),
  'isolated-test-signature',
].join('.')
const profile = { id: actor.id, role: 'manager', name: 'Test account', active: true, notifications: true, require_review: true }
const sharedWorkspace = '00000000-0000-0000-0000-000000000000'
let demoSignup = false
let emailVerified = false
let passwordUpdated = false
let emailFailure = false
let legacyPending = false
let demoRequested = false
const provider = createServer(async (request, response) => {
  const endpoint = new URL(request.url, 'http://localhost')
  response.setHeader('content-type', 'application/json')
  if (endpoint.pathname === '/auth/v1/signup' && emailFailure) {
    response.statusCode = 500
    response.setHeader('sb-request-id','fixture-email-request')
    response.end(JSON.stringify({ code:500, msg:'Error sending confirmation email' }))
  } else if (endpoint.pathname === '/auth/v1/signup') {
    demoSignup = true
    assert.match(endpoint.searchParams.get('redirect_to'), /\/auth\/callback$/)
    response.end(JSON.stringify({ ...actor, confirmed_at: null, email_confirmed_at: null }))
  } else if (endpoint.pathname === '/auth/v1/resend') {
    assert.match(endpoint.searchParams.get('redirect_to'), /\/auth\/callback$/)
    response.end('{}')
  } else if (endpoint.pathname === '/auth/v1/recover') {
    assert.match(endpoint.searchParams.get('redirect_to'), /\/auth\/callback\?recovery=1$/)
    response.end('{}')
  } else if (endpoint.pathname === '/auth/v1/token') {
    if (endpoint.searchParams.get('grant_type') === 'pkce') {
      const chunks = []
      for await (const chunk of request) chunks.push(chunk)
      const input = JSON.parse(Buffer.concat(chunks).toString())
      assert.ok(input.code_verifier)
      if (input.auth_code === 'fixture-signup') emailVerified = true
      else assert.equal(input.auth_code, 'fixture-recovery')
    }

    response.end(JSON.stringify({ access_token: bearer, refresh_token: 'temporary-test-session', expires_in: 3600, token_type: 'bearer', user: actor }))
  } else if (endpoint.pathname === '/auth/v1/user' && request.headers.authorization === `Bearer ${bearer}`) {
    if (request.method === 'PUT') passwordUpdated = true
    response.end(JSON.stringify(actor))
  } else if (endpoint.pathname === '/auth/v1/logout') {
    response.statusCode = 204
    response.end()
  } else if (endpoint.pathname === '/rest/v1/profiles') {
    response.end(JSON.stringify(demoSignup || legacyPending ? { ...profile, role: 'employee', active: false } : profile))
  } else if (endpoint.pathname === '/rest/v1/rpc/intentos_provision_demo') {
    response.end(JSON.stringify(legacyPending ? null : demoSignup ? (emailVerified ? actor.id : null) : sharedWorkspace))
  } else if (endpoint.pathname === '/rest/v1/rpc/intentos_demo_access_request' && legacyPending) {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { actor: requestingUser, submit } = JSON.parse(Buffer.concat(chunks).toString())
    assert.equal(requestingUser,actor.id)
    demoRequested ||= submit
    response.end(JSON.stringify(demoRequested ? 'requested' : 'requestable'))
  } else if (endpoint.pathname === '/rest/v1/rpc/intentos_can') {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { permission } = JSON.parse(Buffer.concat(chunks).toString())
    response.end(JSON.stringify(!demoSignup || ['read_business','write_tasks','use_intents','create_reports'].includes(permission)))
  } else if (endpoint.pathname === '/rest/v1/orders' && demoSignup) {
    assert.equal(request.headers.authorization, `Bearer ${bearer}`)
    assert.equal(endpoint.searchParams.get('workspace_id'), `eq.${actor.id}`)
    response.end(JSON.stringify([{
      id:'DEMO-ORDER', customer_id:'DEMO-CUSTOMER', amount:25, status:'pending', payment_status:'pending', created_at:new Date().toISOString(),
    }]))
  } else if (endpoint.pathname === '/rest/v1/audit_logs' && request.method === 'POST') {
    response.statusCode = 201
    response.end()
  } else {
    response.statusCode = 404
    response.end(JSON.stringify({ code: 'PGRST205', message: 'Fixture route not provided' }))
  }
})
provider.listen(0, '127.0.0.1')
await once(provider, 'listening')
const nonce = createServer()
nonce.listen(0, '127.0.0.1')
await once(nonce, 'listening')
const { port } = nonce.address()
await new Promise((resolve) => nonce.close(resolve))
const base = `http://127.0.0.1:${port}`
const next = spawn(process.execPath, ['node_modules/next/dist/bin/next','dev','--webpack','--hostname','127.0.0.1','--port',String(port)], {
  env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${provider.address().port}`,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'isolated-public-key', SUPABASE_SECRET_KEY: 'isolated-database-key',
    GEMINI_API_KEY: '', APP_URL: base, NEXT_TELEMETRY_DISABLED: '1' },
  stdio: ['ignore','pipe','pipe'],
})
let logs = ''
next.stdout.on('data', (chunk) => { logs += chunk })
next.stderr.on('data', (chunk) => { logs += chunk })
let browser
try {
  for (let i = 0; i < 120; i++) {
    if (/Ready in/.test(logs)) break
    if (next.exitCode !== null) throw new Error(logs)
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, headless: true })
  const desktop = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  const errors = []
  desktop.on('pageerror', (error) => errors.push(error.message))

  async function signIn(page) {
    await page.goto(base + '/intent')
    await page.waitForURL('**/login')
    await page.getByLabel('Email address').fill(actor.email)
    await page.getByLabel('Password', { exact: true }).fill('integration-fixture')
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor()
    const cookies = await page.context().cookies()
    assert.ok(cookies.some((cookie) => cookie.name.startsWith('sb-') && cookie.httpOnly))
    await page.reload()
    await page.getByRole('heading', { name: 'Overview', level: 1 }).waitFor()
  }

  await signIn(desktop)
  assert.equal((await desktop.request.get(base + '/api/auth/session')).status(), 200)
  const foreign = await desktop.request.post(base + '/api/intents', { headers: { origin: 'https://outside.example.invalid' }, data: { objective: 'Show orders' } })
  assert.equal(foreign.status(), 403)

  const routes = ['', 'intent', 'workflows', 'orders', 'transactions', 'inventory', 'customers', 'tasks', 'reports', 'audit', 'settings']
  for (const section of routes) {
    assert.equal((await desktop.goto(base + '/' + section)).status(), 200)
    await desktop.locator('h1').waitFor()
  }

  const workflow = {
    id: 'browser-contract', intentId: 'test-intent', status: 'pending', createdAt: new Date().toISOString(),
    steps: [
      { id:'find', name:'Find order', status:'pending', dependencies:[] },
      { id:'change', name:'Update order status', status:'pending', dependencies:['find'] },
    ],
    clarification: { question:'Specify the order ID' },
  }
  const approval = {
    id: 'isolated-approval', workflowId: workflow.id, action:'Update order status', reason:'Sensitive change',
    affectedRecords:['DEMO-O01'], expectedChanges:{ status:'processing' }, risk:'high', status:'pending',
  }
  await desktop.route(base + '/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/api/intents' && route.request().method() === 'POST') {
      return route.fulfill({ json:{ intent:{ id:'test-intent', objective:'Process an order' }, workflow } })
    }
    if (path.endsWith('/clarification')) {
      assert.equal(route.request().postDataJSON().answer,'DEMO-O01')
      delete workflow.clarification
      return route.fulfill({ json:workflow })
    }
    if (path.endsWith('/execute')) {
      const approved = approval.status === 'approved'
      workflow.status = approved ? 'completed' : 'awaiting_approval'
      workflow.steps[0].status = 'completed'
      workflow.steps[1].status = approved ? 'completed' : 'awaiting_approval'
      workflow.approval = approved ? undefined : approval
      workflow.results = approved ? [{ kind:'records', title:'Updated record', rows:[{ id:'DEMO-O01',status:'processing' }] }] : []
      workflow.verification = approved ? 'Order state verified.' : undefined
      return route.fulfill({ json:workflow })
    }
    if (path.endsWith('/approve')) {
      approval.status = 'approved'
      return route.fulfill({ json:approval })
    }
    if (path === '/api/workflows/browser-contract') return route.fulfill({ json:workflow })
    return route.continue()
  })
  await desktop.goto(base + '/intent')
  await desktop.getByRole('textbox', { name:'Describe an objective' }).fill('Process an order')
  await desktop.getByRole('button', { name:'Submit intent' }).click()
  await desktop.getByRole('textbox', { name:'Clarification answer' }).fill('DEMO-O01')
  await desktop.getByRole('button', { name:'Submit answer' }).click()
  await desktop.getByRole('button', { name:'Execute', exact:true }).click()
  await desktop.getByRole('button', { name:'Review proposed changes' }).click()
  await desktop.getByRole('button', { name:'Approve', exact:true }).click()
  await desktop.getByRole('cell', { name:'DEMO-O01' }).waitFor()
  assert.equal(await desktop.locator('.react-flow__node').count(),2)
  await desktop.getByRole('button', { name:'Verification', exact:true }).click()
  await desktop.getByText('Order state verified.', { exact:true }).waitFor()
  await desktop.getByRole('button', { name:'Account menu' }).first().click()
  await desktop.getByRole('button', { name:'Sign out', exact:true }).click()
  await desktop.waitForURL('**/login')
  assert.equal(await (await desktop.request.get(base + '/api/auth/session')).json(),null)
  assert.deepEqual(errors,[])

  const mobile = await browser.newPage({ viewport:{ width:390,height:844 },isMobile:true,hasTouch:true })
  await signIn(mobile)
  for (const section of routes) {
    await mobile.goto(base + '/' + section)
    assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= 390), `Horizontal overflow on ${section}`)
  }
  await mobile.getByRole('button', { name:'Open navigation' }).click()
  await mobile.getByRole('link', { name:'Intent Command Center', exact:true }).click()
  await mobile.getByRole('heading', { name:'Intent Command Center',level:1 }).waitFor()
  const signup = await browser.newPage()
  emailFailure = true
  const smtpFailure = await signup.request.post(base + '/api/auth/register',{data:{email:actor.email,password:'integration-fixture'}})
  assert.equal(smtpFailure.status(),503)
  assert.deepEqual(await smtpFailure.json(),{
    message:'IntentOS could not send the authentication email. Ask the workspace operator to check email delivery, then try again.',
    code:'auth_email_delivery', requestId:'fixture-email-request',
  })
  emailFailure = false
  assert.equal((await signup.request.post(base + '/api/auth/resend-confirmation',{data:{email:actor.email}})).status(),200)
  await signup.goto(base + '/register')
  await signup.getByLabel('Email address').fill(actor.email)
  await signup.getByLabel('Password', { exact: true }).fill('integration-fixture')
  await signup.getByLabel('Confirm password').fill('integration-fixture')
  await signup.getByRole('button', { name: 'Create account' }).click()
  await signup.getByText('Check your email to confirm your account.').waitFor()
  assert.equal(await (await signup.request.get(base + '/api/auth/session')).json(),null)
  const confirm = await signup.request.get(base + '/auth/callback?code=fixture-signup',{maxRedirects:0})
  assert.equal(confirm.headers().location,base+'/')
  await signup.goto(base)
  await signup.getByText('Demo workspace', { exact: true }).waitFor()
  const demoSession = await (await signup.request.get(base + '/api/auth/session')).json()
  assert.equal(demoSession.role,'employee')
  assert.equal(demoSession.active,true)
  assert.equal(demoSession.demo,true)
  assert.equal(await signup.getByText('Workspace access pending').count(),0)
  const orders = await signup.request.get(base + '/api/orders')
  assert.equal(orders.status(),200)
  assert.deepEqual((await orders.json()).map((order)=>order.id),['DEMO-ORDER'])
  assert.equal((await signup.request.get(base + '/api/audit')).status(),403)
  await signup.request.post(base + '/api/auth/logout')
  await signup.goto(base + '/login')
  await signup.getByRole('button', {name:'Forgot password?'}).click()
  await signup.getByLabel('Email address').fill(actor.email)
  await signup.getByRole('button', {name:'Request reset'}).click()
  await signup.getByText('Password reset requested.',{exact:false}).waitFor()
  const recover = await signup.request.get(base + '/auth/callback?recovery=1&code=fixture-recovery',{maxRedirects:0})
  assert.equal(recover.headers().location,base+'/reset-password')
  await signup.goto(base + '/reset-password')
  await signup.getByLabel('New password',{exact:true}).fill('updated-fixture-password')
  await signup.getByLabel('Confirm password',{exact:true}).fill('updated-fixture-password')
  await signup.getByRole('button',{name:'Update password'}).click()
  await signup.getByText('Password updated.',{exact:true}).waitFor()
  assert.equal(passwordUpdated,true)
  assert.equal(await (await signup.request.get(base + '/api/auth/session')).json(),null)
  legacyPending = true
  const legacy = await browser.newPage()
  await signIn(legacy)
  await legacy.getByText('Workspace access pending',{exact:true}).waitFor()
  await legacy.getByRole('button',{name:'Request demo access'}).click()
  await legacy.getByText('Your demo access request is waiting for operator review.').waitFor()
  await legacy.reload()
  await legacy.getByText('Your demo access request is waiting for operator review.').waitFor()
  assert.equal((await legacy.request.get(base+'/api/orders')).status(),403)
  console.log('Passed actionable email errors and a persisted legacy demo request without automatic access using isolated responses.')
  console.log('Passed email registration, PKCE confirmation, demo access, recovery and post-reset sign-out with isolated Auth responses.')
  console.log('Passed protected routes, login/cookie persistence, CSRF rejection, workflow UI with isolated responses, logout, and mobile navigation.')
} catch (error) {
  console.error(logs)
  throw error
} finally {
  await browser?.close()
  next.kill('SIGTERM')
  provider.close()
}
