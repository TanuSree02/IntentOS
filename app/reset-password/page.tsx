'use client'

import { useState } from 'react'
import Link from 'next/link'
import { fitsPasswordLimit, passwordLengthMessage } from '@/lib/password-policy'
import { request } from '@/lib/services'
import { message, Notice } from '@/components/shared'

export default function ResetPassword() {
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  return <main className="auth-page"><section className="auth-card"><h1>Choose a new password</h1>
    {done ? <><Notice success="Password updated." /><Link href="/login">Sign in</Link></> :
      <form className="auth-form" onSubmit={async (event) => {
        event.preventDefault()
        const data = new FormData(event.currentTarget)
        const password = String(data.get('password') ?? '')
        if (!fitsPasswordLimit(password)) { setError(passwordLengthMessage); return }
        if (password !== data.get('confirmation')) { setError('The passwords do not match.'); return }
        setBusy(true)
        setError('')
        try {
          const result = await request<{ updated: boolean }>('/auth/update-password', { method: 'POST', body: JSON.stringify({ password }) })
          if (result.updated) setDone(true)
        } catch (failure) { setError(message(failure)) }
        finally { setBusy(false) }
      }}>
        <label htmlFor="password">New password</label><div className="auth-field"><input id="password" name="password" type="password" autoComplete="new-password" required minLength={8} /></div>
        <label htmlFor="confirmation">Confirm password</label><div className="auth-field"><input id="confirmation" name="confirmation" type="password" autoComplete="new-password" required minLength={8} /></div>
        <Notice error={error} /><button className="auth-submit" disabled={busy}>Update password</button>
      </form>}
  </section></main>
}
