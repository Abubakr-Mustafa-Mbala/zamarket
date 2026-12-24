import { useState } from 'react'
import { supabase } from '../lib/supabase'
import PasswordField from './PasswordField'
import { MIN_PASSWORD, USE_GOOGLE, checkNewAccount, isGmail, readSignUp } from '../lib/signUp'

// Email + password sign-up. Once the account exists the person is signed in,
// and whatever page holds this form carries on by itself (the join link opens
// its last step, the sign-in page opens their home).
//   back      the page to return to from a confirmation email
//   name      saved on the new profile, when we already know it
//   onGoogle  opens Google (a Gmail address must go that way)
//   onSignIn  called with the email when they should sign in instead
export default function CreateAccount({ back = '/login', name = '', email: first = '', onGoogle, onSignIn }) {
  const [f, setF] = useState({ email: first, password: '', confirm: '' })
  const [err, setErr] = useState(null)
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const set = (k) => (v) => { setF((c) => ({ ...c, [k]: v })); setErr(null) }
  const email = f.email.trim()
  const gmail = isGmail(email)

  const submit = async (e) => {
    e.preventDefault()
    if (busy) return
    if (gmail) { onGoogle?.(); return }
    const problem = checkNewAccount(f)
    if (problem) {
      setErr(problem)
      document.getElementById(`new-${problem.field}`)?.focus()
      return
    }
    setBusy(true); setErr(null)
    let res
    try {
      res = readSignUp(await supabase.auth.signUp({
        email,
        password: f.password,
        options: {
          emailRedirectTo: `${window.location.origin}${back}`,
          ...(name ? { data: { full_name: name } } : {}),
        },
      }))
    } catch {
      res = readSignUp({ error: { status: 0, message: 'network' } })
    }
    if (res.state === 'in') return // stays busy while the page moves on
    setBusy(false)
    if (res.state === 'check') { setSent(true); return }
    setErr(res)
  }

  if (sent) return (
    <div className="stack-sm" role="status">
      <strong>Check your email</strong>
      <p className="small">We sent a link to <b>{email}</b>. Open it on this phone to confirm your email, and you will come back here to finish.</p>
      <p className="small muted">Look in your spam or junk folder too. If you do not land back on this page, open your ZaMarket link again and sign in.</p>
      <button type="button" className="linkish" onClick={() => setSent(false)}>Use a different email</button>
    </div>
  )

  return (
    <form onSubmit={submit} className="stack-sm" noValidate>
      <div className="field">
        <label htmlFor="new-email">Email</label>
        <input id="new-email" className="input" type="email" inputMode="email" autoComplete="username"
          autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="name@icloud.com"
          value={f.email} onChange={(e) => set('email')(e.target.value)} aria-invalid={err?.field === 'email'} />
      </div>
      {gmail ? <>
        <p className="small" role="status">{USE_GOOGLE}</p>
        <button className="btn primary block">Continue with Google</button>
      </> : <>
      <PasswordField id="new-password" label="Choose a password" value={f.password} onChange={set('password')} autoComplete="new-password"
        hint={f.password.length >= MIN_PASSWORD ? '✓ Long enough' : f.password ? `At least ${MIN_PASSWORD} characters (${f.password.length} so far)` : `At least ${MIN_PASSWORD} characters`} />
      <PasswordField id="new-confirm" label="Type the password again" value={f.confirm} onChange={set('confirm')} autoComplete="new-password"
        hint={f.confirm && f.confirm === f.password ? '✓ They match' : ''} />
      <p className="small bad auth-error" role="alert" aria-live="assertive">{err?.message || ''}</p>
      {err?.state === 'taken' && onSignIn && <button type="button" className="btn block" onClick={() => onSignIn(email)}>Sign in instead</button>}
      <button className="btn primary block" disabled={busy || !email || !f.password || !f.confirm}>
        {busy ? <><span className="btn-spin" aria-hidden="true" /> Creating…</> : 'Create account'}
      </button>
      </>}
    </form>
  )
}
