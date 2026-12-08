import { NextResponse, type NextRequest } from 'next/server'
import { authClient } from '@/lib/server/supabase'

export async function GET(request: NextRequest) {
  const url = request.nextUrl
  const code = url.searchParams.get('code')
  if (code) {
    const auth = await authClient()
    const { error } = await auth.auth.exchangeCodeForSession(code)
    if (!error) return NextResponse.redirect(new URL(url.searchParams.get('recovery') === '1' ? '/reset-password' : '/', url))
  }
  return NextResponse.redirect(new URL('/login?error=invalid_link', url))
}
