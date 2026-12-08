import { NextResponse, type NextRequest } from 'next/server'
import { siteUrl } from '@/lib/server/auth'
import { authClient } from '@/lib/server/supabase'

export async function GET(request: NextRequest) {
  const url = request.nextUrl
  const origin = siteUrl()
  const code = url.searchParams.get('code')
  if (code) {
    const auth = await authClient()
    const { error } = await auth.auth.exchangeCodeForSession(code)
    if (!error) return NextResponse.redirect(new URL(url.searchParams.get('recovery') === '1' ? '/reset-password' : '/', origin))
    if (error.status === 0 || error.status === 429 || (error.status ?? 0) >= 500) {
      return NextResponse.redirect(new URL('/login?error=auth_unavailable', origin))
    }
  }
  return NextResponse.redirect(new URL('/login?error=invalid_link', origin))
}
