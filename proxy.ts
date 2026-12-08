import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { boundedFetch } from '@/lib/server/bounded-fetch'

export async function proxy(request: NextRequest) {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
  if (!url || !key) return NextResponse.redirect(new URL('/login', request.url))
  let response = NextResponse.next({ request })
  const client = createServerClient(url, key, {
    global: { fetch: boundedFetch },
    cookieOptions: { httpOnly: true, sameSite: 'lax', secure: request.nextUrl.protocol === 'https:' },
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(items) {
        items.forEach(({ name, value }) => request.cookies.set(name, value))
        response = NextResponse.next({ request })
        items.forEach(({ name, value, options }) => response.cookies.set(name, value, options))
      },
    },
  })
  const { data, error } = await client.auth.getUser()
  if (data.user) return response
  const login = new URL('/login', request.url)
  if (error && (error.status === 0 || error.status === 429 || (error.status ?? 0)>=500)) login.searchParams.set('error','auth_unavailable')
  const redirect = NextResponse.redirect(login)
  response.cookies.getAll().forEach((cookie) => redirect.cookies.set(cookie))
  return redirect
}

export const config = {
  matcher: ['/', '/intent', '/workflows', '/orders', '/transactions', '/inventory', '/customers', '/tasks', '/reports', '/audit', '/settings'],
}
