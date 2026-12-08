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
const provider = createServer((request, response) => {
  const endpoint = new URL(request.url, 'http://localhost')
  response.setHeader('content-type', 'application/json')
  if (endpoint.pathname === '/auth/v1/token') {
    response.end(JSON.stringify({ access_token: bearer, refresh_token: 'temporary-test-session', expires_in: 3600, token_type: 'bearer', user: actor }))
  } else if (endpoint.pathname === '/auth/v1/user' && request.headers.authorization === `Bearer ${bearer}`) {
    response.end(JSON.stringify(actor))
  } else if (endpoint.pathname === '/auth/v1/logout') {
    response.statusCode = 204
    response.end()
  } else if (endpoint.pathname === '/rest/v1/profiles') {
    response.end(JSON.stringify(profile))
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
  console.log('Passed protected routes, login/cookie persistence, CSRF rejection, workflow UI with isolated responses, logout, and mobile navigation.')
} catch (error) {
  console.error(logs)
  throw error
} finally {
  await browser?.close()
  next.kill('SIGTERM')
  provider.close()
}
