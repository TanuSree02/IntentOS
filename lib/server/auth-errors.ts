type UpstreamAuthError = { status?: number; code?: string; message?: string }

export function classifyAuthFailure(error: UpstreamAuthError) {
  const code = error.code ?? ''
  const status = error.status ?? 0
  const detail = error.message ?? ''
  if (code === 'over_email_send_rate_limit' || (status === 429 && /email rate limit/i.test(detail))) {
    return { status:429, code:'email_rate_limit', message:'The verification email limit was reached. Wait before requesting another email.' }
  }
  if (status === 429) return { status:429, code:'auth_rate_limit', message:'Too many authentication requests. Wait before trying again.' }
  if (/error sending (?:confirmation|recovery|password reset|email|magic link)|smtp|gomail/i.test(detail) || code === 'email_address_not_authorized') {
    return { status:503, code:'auth_email_delivery', message:'IntentOS could not send the authentication email. Ask the workspace operator to check email delivery, then try again.' }
  }
  if (/database error (?:saving|creating|updating|querying)/i.test(detail)) {
    return { status:503, code:'auth_database_error', message:'Authentication could not update the account. Ask the workspace operator to check the Auth logs.' }
  }
  if (status === 0 || status >= 500) {
    return { status:503, code:'auth_unavailable', message:'The authentication provider did not complete the request. Try again shortly.' }
  }
  if (code === 'email_not_confirmed') return { status:400, code, message:'Confirm your email before signing in. You can request another confirmation email.' }
  if (code === 'weak_password') return { status:400, code, message:'Choose a stronger password.' }
  if (code === 'same_password') return { status:400, code, message:'Choose a different password.' }
  return { status:400, code:'auth_failed', message:'Authentication failed. Check your credentials or request a fresh link.' }
}
