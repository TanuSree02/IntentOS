'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import { ArrowLeft, ArrowRight, Command, Eye, EyeOff, KeyRound, LockKeyhole, Mail } from 'lucide-react'
import { fitsPasswordLimit, passwordLengthMessage } from '@/lib/password-policy'
import { ApiError, workspaceService } from '@/lib/services'
import { message, Notice } from './shared'

type AuthMode = 'login' | 'register'

export function AuthScreen({ mode }: { mode: AuthMode }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [visible, setVisible] = useState(false)
  const [state, setState] = useState<{ error?: string; success?: string }>({})
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const [emailAction, setEmailAction] = useState<'reset' | 'resend'>()
  const register = mode === 'register'
  useEffect(() => {
    const error = new URLSearchParams(window.location.search).get('error')
    if (error === 'invalid_link') {
      setState({ error: 'This email link is invalid or expired. Request a fresh link and open it in the browser that requested it.' })
    } else if (error === 'auth_unavailable') setState({ error: 'The authentication provider could not verify the session. Try again shortly.' })
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    setState({})
    if (register && !emailAction && !fitsPasswordLimit(password)) { setState({ error: passwordLengthMessage }); return }
    if (register && !emailAction && password !== confirmation) { setState({ error: 'The passwords do not match.' }); return }
    submitting.current = true
    setBusy(true)
    try {
      if (emailAction) {
        const result = await (emailAction === 'reset' ? workspaceService.resetPassword(email.trim()) : workspaceService.resendConfirmation(email.trim()))
        if (!result.accepted) throw new Error('The email request was not accepted.')
        setState({ success: emailAction === 'reset' ? 'Password reset requested. Check your email for next steps.' :
          'If this address has an unconfirmed account, check your inbox for a confirmation email.' })
      } else {
        const result = await workspaceService.authenticate(mode, email.trim(), password)
        if (result.confirmationRequired) setState({ success: 'Check your email to confirm your account.' })
        else if (result.user) window.location.replace('/')
        else throw new Error('Authentication was not confirmed.')
      }
    } catch (error) {
      const reference = error instanceof ApiError && error.requestId ? ` Reference ${error.requestId}.` : ''
      setState({ error: message(error) + reference })
    }
    finally { submitting.current = false; setBusy(false) }
  }
  return <main className="auth-page">
    <div className="auth-grid" aria-hidden="true" />
    <header className="auth-topbar"><Link href="/" className="auth-brand"><span className="auth-brand-icon"><Command size={17} /></span><span>Intent<span>OS</span></span></Link><Link href="/" className="auth-back"><ArrowLeft size={14} /> Back to workspace</Link></header>
    <section className="auth-card">
      <div className="auth-card-mark"><LockKeyhole size={18} /></div>
      <h1>{emailAction === 'reset' ? 'Reset your password' : emailAction === 'resend' ? 'Resend confirmation' : register ? 'Create your account' : 'Welcome back'}</h1>
      <p className="auth-intro">{emailAction ? 'Enter the email for your workspace account.' : register ? 'Set up your IntentOS workspace identity.' : 'Sign in to continue to your IntentOS workspace.'}</p>
      <form onSubmit={submit} className="auth-form">
        <label className="auth-label" htmlFor="auth-email">Email address</label>
        <div className="auth-field"><Mail size={15} /><input id="auth-email" type="email" autoComplete="email" required placeholder="you@company.com" value={email} onChange={(event) => setEmail(event.target.value)} /></div>
        {!emailAction && <>
          <div className="auth-password-label"><label className="auth-label" htmlFor="auth-password">Password</label>{!register && <button type="button" className="text-action" disabled={busy} onClick={() => { setEmailAction('reset'); setState({}) }}>Forgot password?</button>}</div>
          <div className="auth-field"><KeyRound size={15} /><input id="auth-password" type={visible ? 'text' : 'password'} autoComplete={register ? 'new-password' : 'current-password'} required minLength={register ? 8 : undefined} value={password} onChange={(event) => setPassword(event.target.value)} /><button type="button" className="auth-eye" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible(!visible)}>{visible ? <EyeOff size={15} /> : <Eye size={15} />}</button></div>
          {register && <><label className="auth-label" htmlFor="confirmation">Confirm password</label><div className="auth-field"><KeyRound size={15} /><input id="confirmation" type={visible ? 'text' : 'password'} autoComplete="new-password" required minLength={8} value={confirmation} onChange={(event) => setConfirmation(event.target.value)} /></div></>}
        </>}
        <Notice {...state} />
        <button className="auth-submit" type="submit" disabled={busy}>{busy ? 'Submitting…' : emailAction === 'reset' ? 'Request reset' : emailAction === 'resend' ? 'Send confirmation' : register ? 'Create account' : 'Sign in'}<ArrowRight size={15} /></button>
      </form>
      <div className="auth-switch">{emailAction ? <button type="button" className="text-action" disabled={busy} onClick={() => { setEmailAction(undefined); setState({}) }}>{register ? 'Back to registration' : 'Back to sign in'}</button> : <>{register ? 'Already have an account?' : 'New to IntentOS?'} <Link href={register ? '/login' : '/register'}>{register ? 'Sign in' : 'Create an account'}</Link></>}</div>
      {!emailAction && <button type="button" className="text-action" disabled={busy} onClick={() => { setEmailAction('resend'); setState({}) }}>Resend confirmation email</button>}
    </section>
    <footer className="auth-footer"><span>IntentOS</span><span>SNH-WD-05 · SpectoV National Hackathon 2026</span></footer>
  </main>
}
