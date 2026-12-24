import { useEffect, useRef, useState } from 'react'
import { PENDING, packPending, readPending } from '../../lib/pendingApplication'
import { Link, useNavigate, useParams, Navigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { Field, Input, Select, useToast, Loading } from '../../components/ui'
import PasswordField from '../../components/PasswordField'
import CreateAccount from '../../components/CreateAccount'
import BrandMark from '../../components/BrandMark'
import { useShowcase, ShowcasePanel, chosenSlugs } from '../../components/Showcase'
import { useDepartments } from '../../lib/departments'
import { recruitmentAttribution } from '../../lib/affiliateRecruitment'
import { trackApplication } from '../../lib/analytics'
import { track, visitorId } from '../../lib/traffic'
import { storedChannel } from '../../lib/channel'

// A path is only safe if it is a path on this site. Resolving it against our
// own origin is the check that cannot be talked around: a scheme, a
// protocol-relative "//host", a backslash variant or an encoded one all end
// up pointing somewhere else, and are rejected.
export function safeNext(value) {
  const raw = String(value || '')
  if (!raw || raw.length > 512) return ''
  // Reject control characters and backslashes before parsing; some browsers
  // treat a backslash as a slash, and the parser may not.
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return ''
  if (!raw.startsWith('/') || raw.startsWith('//')) return ''
  try {
    const origin = window.location.origin
    const url = new URL(raw, origin)
    if (url.origin !== origin) return ''
    return url.pathname + url.search + url.hash
  } catch { return '' }
}

import { homeFor } from '../../lib/homeFor'
export { homeFor }

export function Login() {
  const { user, role, loading } = useAuth()
  const toast = useToast()
  const nav = useNavigate()
  const [sp] = useSearchParams()
  const next = sp.get('next')
  // ?new=1 opens on "Create account"; ?email= carries over what was typed.
  const [creating, setCreating] = useState(sp.get('new') === '1')
  const [f, setF] = useState({ email: '', password: '', full_name: '', phone: '' })
  const [busy, setBusy] = useState(false)
  const [recovery, setRecovery] = useState(false)
  const [showReset, setShowReset] = useState(false)
  const [err, setErr] = useState('')
  const [emailErr, setEmailErr] = useState('')
  const [wait, setWait] = useState(0)
  const pwRef = useRef(null)
  const set = (k) => (v) => setF((c) => ({ ...c, [k]: v }))
  useEffect(() => {
    if (wait <= 0) return undefined
    const t = setTimeout(() => setWait((w) => w - 1), 1000)
    return () => clearTimeout(t)
  }, [wait])
  const checkEmail = () => {
    const e = f.email.trim()
    if (!e) return setEmailErr('')
    if (!e.includes('@')) return setEmailErr('This email is missing an @.')
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return setEmailErr('Check the part after the @, for example name@gmail.com.')
    setEmailErr('')
  }

  // Where to go after signing in.
  //
  // This used to accept anything starting with "/", which is not the same as
  // "somewhere on this site". A browser reads "//evil.com" as a full address
  // on another domain, and "/\\evil.com" the same way — both start with a
  // slash and both leave ZaMarket. A link like
  // zamarket.shop/login?next=//evil.com would therefore land somebody on a
  // stranger's page at the exact moment they had just typed their password,
  // which is the whole shape of a phishing attack.
  //
  // So the destination is resolved against our own origin and only used if it
  // actually stays here. Anything else quietly goes to the normal home page.
  useEffect(() => {
    if (loading || !user || !role) return
    nav(safeNext(next) || homeFor(role), { replace: true })
  }, [user, role, loading])

  // Google handles the password. ZaMarket never sees it.
  const google = async () => {
    setBusy(true)
    const back = `${window.location.origin}/login${next ? `?next=${encodeURIComponent(next)}` : ''}`
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: back, queryParams: { prompt: 'select_account' } },
    })
    if (error) { setBusy(false); toast(error.message, true) }
  }

  const submit = async (e) => {
    e.preventDefault()
    if (busy) return
    const email = f.email.trim()
    if (!email || !f.password) return
    setErr('')
    setBusy(true)
    // Sign in only. A new account has its own form (CreateAccount), so a typo
    // here can never quietly make a second account.
    let res
    try {
      res = await supabase.auth.signInWithPassword({ email, password: f.password })
    } catch {
      res = { error: { status: 0, message: 'network' } }
    }
    setBusy(false)
    if (res.error) {
      setErr(signInError(res.error))
      setF((c) => ({ ...c, email, password: '' }))
      setTimeout(() => pwRef.current?.focus(), 0)
      return
    }

  }

  const requestReset = async (event) => {
    event.preventDefault()
    if (!f.email.trim()) return toast('Enter your account email first', true)
    if (wait > 0) return
    setBusy(true)
    const { error } = await supabase.auth.resetPasswordForEmail(f.email.trim(), {
      redirectTo: `${window.location.origin}/reset-password`,
    })
    setBusy(false)
    if (error) return toast('Could not request a recovery link. Please check your details or contact ZaMarket support.', true)
    setRecovery(true)
    setWait(60)
  }

  return (
    <AuthLayout>
      <div>
        <h1>{creating ? 'Create your account' : 'Sign in to your account'}</h1>
        <p className="small muted">{creating ? 'Gmail? Use Google. Any other email works with a password you choose.' : 'Customers, sellers and affiliates all sign in here.'}</p>
      </div>

      <button type="button" className="btn google block" onClick={google} disabled={busy}>
        <GoogleMark />
        {busy ? 'Opening Google…' : 'Continue with Google'}
      </button>

      {/* Google stays first: it can recover a lost account. Email and
          password is there for people who have no Google account. */}
      <div className="auth-or"><span>or</span></div>
      {creating ? (
        <CreateAccount email={f.email} onGoogle={google} back={next && safeNext(next) ? safeNext(next) : '/login'}
          onSignIn={(email) => { setF((c) => ({ ...c, email, password: '' })); setErr(''); setCreating(false) }} />
      ) : (
      <form onSubmit={submit} className="stack-sm" noValidate>
        <div className="field">
          <label htmlFor="signin-email">Email</label>
          <input id="signin-email" className="input" type="email" inputMode="email" autoComplete="username"
            autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="name@example.com"
            value={f.email} onChange={(e) => { set('email')(e.target.value); if (emailErr) setEmailErr('') }} onBlur={checkEmail}
            aria-invalid={!!emailErr} aria-describedby="signin-email-err" />
          <div id="signin-email-err" className="hint bad" aria-live="polite">{emailErr}</div>
        </div>
        <PasswordField ref={pwRef} id="signin-password" label="Password" value={f.password} onChange={set('password')} autoComplete="current-password" />
        <div className="auth-forgot">
          <button type="button" className="linkish" onClick={() => setShowReset((v) => !v)} aria-expanded={showReset}>Forgot password?</button>
        </div>
        <p className="small bad auth-error" role="alert" aria-live="assertive">{err}</p>
        <button className="btn primary block" disabled={busy || !f.email.trim() || !f.password}>
          {busy ? <><span className="btn-spin" aria-hidden="true" /> Signing in…</> : 'Sign in'}
        </button>
      </form>
      )}

      {showReset && !creating && (
        <form onSubmit={requestReset} className="stack-sm auth-reset">
          <p className="small muted">Type your email in the box above, then we'll send a link to choose a new password.</p>
          <button className="btn block" disabled={busy || wait > 0}>{wait > 0 ? `Send again in ${wait}s` : recovery ? 'Send the link again' : 'Send the recovery link'}</button>
          {recovery && <p className="small" aria-live="polite">If an account exists for {f.email.trim()}, we've sent a recovery link. Check your inbox and your spam folder. The link works once.</p>}
          <p className="tiny muted">Once you are back in, attach Google from your account page, so next time Google can recover it for you.</p>
        </form>
      )}

      <p className="small muted auth-foot">
        {creating
          ? <>Already have an account? <button type="button" className="linkish" onClick={() => setCreating(false)}>Sign in</button></>
          : <>New to ZaMarket? <button type="button" className="linkish" onClick={() => { setErr(''); setCreating(true) }}>Create account</button></>}
      </p>
      <p className="tiny muted auth-foot">
        Seller or affiliate and can't get in? <Link to="/recover">Get back into your account</Link>
      </p>
    </AuthLayout>
  )
}

// Full-screen sign-in: the form on the left, a real photo of what ZaMarket
// sells on the right. On phones the photo steps aside and the form is the page.
export function AuthLayout({ children }) {
  const { settings } = useAuth()
  const photos = useShowcase(chosenSlugs(settings?.home_photos))
  return (
    <div className="auth-split">
      <main className="auth-side">
        <Link to="/" className="auth-brand" aria-label="ZaMarket home">
          <BrandMark size={28} />
          <span>ZaMarket</span>
        </Link>
        <div className="auth-form stack">{children}</div>
        <p className="tiny muted auth-legal">Your Google password is never seen or stored by ZaMarket.</p>
      </main>
      <ShowcasePanel photos={photos} />
    </div>
  )
}

// Google's own mark, drawn so it renders without loading anything.
export function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5a5.6 5.6 0 0 1-2.4 3.7v3h3.9c2.3-2.1 3.5-5.2 3.5-8.9Z" />
      <path fill="#34A853" d="M12 24c3.2 0 5.9-1.1 7.9-2.9l-3.9-3c-1.1.7-2.4 1.2-4 1.2-3.1 0-5.7-2.1-6.6-4.9H1.4v3.1A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.4 14.4a7.2 7.2 0 0 1 0-4.6V6.7H1.4a12 12 0 0 0 0 10.7l4-3Z" />
      <path fill="#EA4335" d="M12 4.7c1.8 0 3.3.6 4.6 1.8l3.4-3.4A12 12 0 0 0 1.4 6.7l4 3.1C6.3 6.9 8.9 4.7 12 4.7Z" />
    </svg>
  )
}

export function ResetPassword() {
  const toast = useToast()
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [done, setDone] = useState(false)

  useEffect(() => {
    let alive = true
    // Supabase completes the recovery URL exchange and exposes the resulting
    // recovery session. This never asks a user to send a password to support.
    supabase.auth.getSession().then(({ data }) => { if (alive) setReady(!!data?.session) })
    const { data: listener } = supabase.auth.onAuthStateChange((event, session) => {
      if (alive && (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN')) setReady(!!session)
    })
    return () => { alive = false; listener.subscription.unsubscribe() }
  }, [])

  const save = async (event) => {
    event.preventDefault()
    if (password.length < 12) return toast('Use at least 12 characters', true)
    if (!ready) return toast('Open the latest recovery link in your email first', true)
    setBusy(true)
    const { error } = await supabase.auth.updateUser({ password })
    setBusy(false)
    if (error) return toast(/same|different/i.test(error.message || '') ? 'Choose a password you have not used before.' : 'We could not save the new password. Open the latest recovery link and try again.', true)
    setDone(true)
    toast('Password changed')
  }

  return <AuthLayout>
    <h1>Choose a new password</h1>
    {done ? <><p>Password updated. Your listings, orders and earnings stay with the same account.</p><Link className="btn primary" to="/account">Go to account</Link></> :
      <><p className="small muted">Open the secure link from your email, then choose a new password. Never share a recovery link with anyone.</p>
      {!ready && <p className="small">No recovery session yet. Please open the email recovery link or request a new one from the login page.</p>}
      <form className="stack-sm" onSubmit={save}>
        <PasswordField id="reset-password" label="New password" value={password} onChange={setPassword} autoComplete="new-password"
          hint={password.length >= 12 ? '✓ Long enough' : `At least 12 characters (${password.length} so far). Use the eye to check what you typed.`} />
        <button className="btn primary block" disabled={!ready || busy}>{busy ? 'Saving…' : 'Update password'}</button>
      </form></>}
  </AuthLayout>
}

// Plain customer account page (no partner role yet)
export function Account() {
  const { profile, user, signOut, loading, role } = useAuth()
  const toast = useToast()
  const [linking, setLinking] = useState(false)
  const googleConnected = user?.identities?.some((identity) => identity.provider === 'google')
  const connectGoogle = async () => {
    setLinking(true)
    const { error } = await supabase.auth.linkIdentity({ provider: 'google', options: { redirectTo: `${window.location.origin}/account` } })
    setLinking(false)
    if (error) toast(error.message || 'Could not link Google. Contact support without sharing your password.', true)
  }
  if (loading) return <Loading />
  if (!profile) return <Navigate to="/login" replace />
  if (homeFor(role) !== '/account') return <Navigate to={homeFor(role)} replace />
  return (
    <div className="stack" style={{ maxWidth: 520 }}>
      <h1>Hi {profile.full_name || 'there'}</h1>
      <div className="card stack-sm">
        <p>Your account is set up. You can shop as a customer, or apply to join as a partner.</p>
        <div className="btn-row">
          <Link className="btn primary" to="/apply/reseller">Apply to be an affiliate</Link>
          <Link className="btn" to="/apply/vendor">Apply to sell as a vendor</Link>
        </div>
      </div>
      <div className="card stack-sm">
        <h2>Account security and recovery</h2>
        <p className="small muted">Your purchases, seller listings and affiliate earnings remain tied to this account. Link Google while you are already signed in; never create a second account to recover earnings.</p>
        <p className="small">Google sign-in: <strong>{googleConnected ? 'Connected' : 'Not linked yet'}</strong></p>
        {!googleConnected && <button className="btn primary" disabled={linking} onClick={connectGoogle}>{linking ? 'Opening Google…' : 'Link Google to this account'}</button>}
        <p className="tiny muted">Google linking requires the identity-linking option to be enabled in Supabase Auth. Keep your existing login method until linking and sign-in have both been tested.</p>
        <p className="tiny muted">Lost access to all login methods? Contact ZaMarket support for identity verification and a protected account-recovery review. We do not reset payouts based only on a message.</p>
      </div>
      <button className="btn ghost" onClick={signOut}>Sign out</button>
    </div>
  )
}


function buildRow(isVendor, f, user, profile, attribution = {}) {
  return isVendor
    ? { user_id: user.id, business_name: f.business_name, owner_name: f.full_name || profile?.full_name, phone: f.phone || profile?.phone, email: user.email, location: f.location, category: f.category || null, description: f.description, delivery_capability: f.delivery_capability || null, return_policy: f.return_policy || null, links: f.links || null, licenses: f.licenses || null, payout_info: f.payout_info || null, application_source: attribution.source || 'direct', application_campaign: attribution.campaign || 'organic', agreed_terms: true }
    : { user_id: user.id, full_name: f.full_name || profile?.full_name, phone: f.phone || profile?.phone, email: user.email, location: f.location, experience: f.experience || null, categories: f.categories || null, application_source: attribution.source || 'direct', application_campaign: attribution.campaign || 'organic', agreed_terms: true }
}

function BigText({ label, hint, optional, ...rest }) {
  return (
    <label className="big-field">
      <span className="big-label">{label}{optional && <span className="muted" style={{ fontWeight: 400 }}> (optional)</span>}</span>
      <input className="big-input" {...rest} />
      {hint && <span className="big-hint">{hint}</span>}
    </label>
  )
}

export function Apply() {
  const DEPARTMENTS = useDepartments()
  const { kind } = useParams()
  const [searchParams] = useSearchParams()
  const attribution = recruitmentAttribution(searchParams, storedChannel())
  const resumePath = `/apply/${kind}${searchParams.toString() ? `?${searchParams.toString()}` : ''}`
  const loginPath = `/login?next=${encodeURIComponent(resumePath)}`
  const { user, profile, loading, refresh } = useAuth()
  const toast = useToast()
  const isVendor = kind === 'vendor'
  const table = isVendor ? 'vendors' : 'resellers'
  const [existing, setExisting] = useState(undefined)
  const [f, setF] = useState({})
  const [busy, setBusy] = useState(false)
  const [waitingEmail, setWaitingEmail] = useState(false)
  // Sent without signing in (the usual way now): the team calls them back.
  const [sentQuick, setSentQuick] = useState(null)
  const [withGoogle, setWithGoogle] = useState(false)
  // Facebook, Instagram and TikTok open links in their own browser, where
  // Google refuses to sign anyone in. There, only the no-sign-in way is shown.
  const inApp = typeof navigator !== 'undefined' && /FBAN|FBAV|FB_IAB|Instagram|musical_ly|TikTok|Line\//i.test(navigator.userAgent || '')
  const [terms, setTerms] = useState(null)
  const set = (k) => (e) => setF((c) => ({ ...c, [k]: e.target.value }))
  // Counted once per visit: did they start the form at all? (Visitors & Traffic: apply_start)
  const started = useRef(false)
  const markStart = () => {
    if (started.current) return
    started.current = true
    track('apply_start', { path: window.location.pathname })
  }

  useEffect(() => {
    supabase.from('settings').select('key,value').in('key', ['reseller_terms', 'vendor_terms'])
      .then(({ data }) => setTerms(Object.fromEntries((data || []).map((r) => [r.key, r.value]))))
  }, [])

  // Load existing application, or send one saved before email confirmation.
  // Runs once per person: signing in fires this more than once, and each run
  // used to send the saved application again (one person, two applications).
  const sending = useRef('')
  const mine = () => supabase.from(table).select('*').eq('user_id', user.id).order('created_at').limit(1).maybeSingle()
  useEffect(() => {
    if (!user) return
    const key = `${user.id}:${kind}`
    if (sending.current === key) return
    sending.current = key
    ;(async () => {
      const { data } = await mine()
      if (!data) {
        try {
          const pending = readPending(localStorage.getItem(PENDING))
          if (!pending || pending.kind === kind) localStorage.removeItem(PENDING)
          if (pending && pending.kind === kind) {
            const { data: made, error } = await supabase.from(table).insert(buildRow(isVendor, pending.f, user, profile, pending.attribution || attribution)).select().single()
            const got = made || (error?.code === '23505' ? (await mine()).data : null)
            if (got) { setExisting(got); await refresh(); return }
          }
        } catch { /* ignore */ }
      }
      setExisting(data || null)
    })()
  }, [user?.id, kind])

  if (loading || (user && existing === undefined)) return <Loading />
  if (existing) return (
    <div className="wizard">
      <div className="done-card">
        <div className="done-tick">{existing.status === 'approved' ? '✓' : '…'}</div>
        <div className="strong">{existing.status === 'pending' ? 'Application received' : existing.status === 'approved' ? "You're approved" : 'Application not active'}</div>
        <div className="small">{existing.status === 'pending' ? "We have it. Our team reviews every application and calls the phone number you gave. Come back to this page any time to see the result." : existing.status === 'approved' ? 'Your dashboard is ready.' : 'Please contact us if you think this is a mistake.'}</div>
      </div>
      {existing.status === 'pending' && (
        <div className="card flat small stack-sm">
          <strong>While you wait</strong>
          {isVendor
            ? <p>Get clear photographs and prices ready for the first things you want to list. Once you are approved you can add them straight away.</p>
            : <p>Read how affiliate selling works, so you are ready to share your first product the day you are approved.</p>}
          <Link to={isVendor ? '/sellers' : '/affiliates'}>{isVendor ? 'See the shops already on ZaMarket →' : 'How affiliate selling works →'}</Link>
        </div>
      )}
      {existing.status === 'approved' && <Link className="btn big primary block" to={isVendor ? '/vendor' : '/sell'}>Open my dashboard</Link>}
    </div>
  )
  if (sentQuick) return (
    <div className="wizard">
      <div className="done-card">
        <div className="done-tick">✓</div>
        <div className="strong">Application received</div>
        <div className="small">Thank you, {sentQuick.name}. Our team reviews every application and will call or WhatsApp you on <b>{sentQuick.phone}</b>, usually within a day. You do not need to do anything else now.</div>
      </div>
      <div className="card flat small stack-sm">
        <strong>What happens next</strong>
        <p>{isVendor
          ? 'We talk with you about what you sell and visit or see where you work from. Once you are approved, we send you a link to make your login and add your products.'
          : 'We talk with you for a few minutes about how it works. Once you are approved, we send you a link to make your login, then you get your own links and the free training.'}</p>
        <Link to={isVendor ? '/sellers' : '/affiliates'}>{isVendor ? 'See the shops already on ZaMarket →' : 'How affiliate selling works →'}</Link>
      </div>
    </div>
  )
  if (waitingEmail) return (
    <div className="wizard">
      <div className="done-card">
        <div className="done-tick">@</div>
        <div className="strong">Check your email</div>
        <div className="small">Tap the link we sent to {f.email}. Then sign in, and your application sends by itself.</div>
      </div>
      <Link className="btn big primary block" to={loginPath}>Sign in</Link>
    </div>
  )

  const submit = async (e) => {
    e.preventDefault()
    setBusy(true)
    try {
      let u = user
      // The usual way: send it now, no account needed yet.
      if (!u && !withGoogle) {
        const details = isVendor ? [f.business_name, f.description].filter(Boolean).join(' · ') : [f.categories, f.experience].filter(Boolean).join(' · ')
        const { data: ok, error } = await supabase.rpc('apply_without_account', {
          p_kind: isVendor ? 'vendor' : 'reseller', p_name: f.full_name || '', p_phone: f.phone || '', p_area: f.location || '',
          p_details: details || null, p_source: attribution?.source || null, p_campaign: attribution?.campaign || null,
          p_visitor: visitorId(),
        })
        if (error) throw new Error(/apply_without_account/.test(error.message) ? 'Applying is being updated. Please try again in a few minutes, or message us on WhatsApp.' : error.message)
        if (!ok) throw new Error('Please check your name and phone number (10 digits, like 0977 123 456).')
        trackApplication(isVendor ? 'vendor' : 'reseller')
        setSentQuick({ name: (f.full_name || '').split(' ')[0], phone: f.phone })
        return
      }
      if (!u) {
        // Sellers and affiliates hold earnings, so their account is the one
        // that must not become unrecoverable. Applying signs them in with
        // Google first and the application is kept until they come back,
        // rather than creating a password account here.
        localStorage.setItem(PENDING, packPending({ kind, f, attribution }))
        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: { redirectTo: `${window.location.origin}${window.location.pathname}` },
        })
        if (error) throw error
        return
      }
      const { data: made, error } = await supabase.from(table).insert(buildRow(isVendor, f, u, profile, attribution)).select().single()
      // Already applied (a second tap): show the one we have.
      if (error?.code === '23505') { const { data: had } = await supabase.from(table).select('*').eq('user_id', u.id).limit(1).maybeSingle(); if (had) { setExisting(had); await refresh(); return } }
      if (error) throw error
      setExisting(made)
      await refresh()
    } catch (err) {
      track('apply_error', { path: window.location.pathname })
      toast(err.message, true)
    } finally {
      setBusy(false)
    }
  }

  const steps = ['Tell us about you', 'We review it', 'We call you']
  const stepList = (
    <ol className="apply-steps" aria-label="How applying works">
      {steps.map((label, i) => (
        <li key={label} className={i === 0 ? 'on' : ''}><b>{i + 1}</b><span>{label}</span></li>
      ))}
    </ol>
  )
  const agreeBox = (
    <label className="check big-check">
      <input type="checkbox" required />
      <span>
        I agree to the rules.{' '}
        <details style={{ display: 'inline' }}>
          <summary style={{ display: 'inline' }}>Read them</summary>
          <span className="small muted" style={{ display: 'block', marginTop: 6 }}>
            {(isVendor ? terms?.vendor_terms : terms?.reseller_terms) || 'Loading the rules…'}
          </span>
        </details>
      </span>
    </label>
  )
  const sendButtons = (
    <>
      <button className="btn big primary block" disabled={busy} onClick={() => setWithGoogle(false)}>
        {busy && !withGoogle ? 'Sending…' : 'Send my application'}
      </button>
      {!user && !inApp && (
        <button className="btn ghost block" disabled={busy} onClick={() => setWithGoogle(true)}>
          {busy && withGoogle ? 'Opening Google…' : 'Or apply and make my login with Google now'}
        </button>
      )}
    </>
  )
  const noAccountNote = !user && (
    <p className="small muted">
      No account or sign-in needed to apply. Once you are approved, we send
      you a link to make your login, with Google or with your email. <Link to={loginPath}>Already have an account? Sign in</Link>
    </p>
  )

  // Affiliates: the boxes come first, so a phone shows them and the Send
  // button on the first screen. How it works follows below the button.
  if (!isVendor) return (
    <form onSubmit={submit} onFocusCapture={markStart} className="wizard apply-form">
      <div className="stack-sm">
        <h1>Become a ZaMarket affiliate</h1>
        <p className="lead">Earn commission sharing products from Lusaka shops. {user ? 'Free to join.' : 'Free, no account needed.'}</p>
      </div>

      <BigText label="Your name" value={f.full_name ?? profile?.full_name ?? ''} onChange={set('full_name')} required autoComplete="name" />
      <BigText label="Phone number" type="tel" inputMode="tel" value={f.phone ?? profile?.phone ?? ''} onChange={set('phone')} required autoComplete="tel" placeholder="e.g. 0977 123 456" />
      <BigText label="Town or area" value={f.location || ''} onChange={set('location')} required placeholder="e.g. Chilenje, Lusaka" />

      {agreeBox}
      <p className="small muted" style={{ margin: 0 }}>
        This is commission work, not a job. Your income depends on real sales.
        There is no salary and no guaranteed earnings. We review every application and call you.
      </p>
      {sendButtons}

      <div className="stack-sm" style={{ marginTop: 12 }}>
        <h2 style={{ fontSize: '1.2rem' }}>How it works</h2>
        {stepList}
      </div>
      <ul className="apply-facts">
        <li><b>Your own link,</b> with ready-made product posts, photos and current prices.</li>
        <li><b>No stock to buy,</b> nothing to carry and no deliveries to make.</li>
        <li><b>Commission on completed sales,</b> tracked in your dashboard.</li>
        <li><b>Paid after the customer receives the order.</b></li>
      </ul>

      <details>
        <summary>Tell us more (optional)</summary>
        <div className="stack mt">
          <BigText label="What would you like to promote?" optional value={f.categories || ''} onChange={set('categories')} placeholder="e.g. phones, beauty" />
          <BigText label="Have you sold things before?" optional value={f.experience || ''} onChange={set('experience')} placeholder="e.g. I sell on WhatsApp status" />
        </div>
      </details>

      <p className="small muted" style={{ margin: 0 }}>
        <Link to="/affiliates">How affiliate selling and the free training work →</Link>
      </p>
      {noAccountNote}
      <p className="tiny muted">We use your application details to evaluate your request and contact you about the affiliate programme. Please provide only your own information. <Link to="/about">See our business details and contact information.</Link></p>
    </form>
  )

  return (
    <form onSubmit={submit} onFocusCapture={markStart} className="wizard apply-form">
      <div className="stack-sm">
        <h1>Sell your products on ZaMarket</h1>
        <p className="lead">Three short steps. It takes a couple of minutes and costs nothing.</p>
        {stepList}
      </div>

      <ul className="apply-facts">
        <li><b>Listing is free.</b> We only earn when something of yours sells.</li>
        <li><b>We handle the order.</b> We take it, confirm it with the customer by phone and deliver it.</li>
        <li><b>You are paid after delivery,</b> and you ask for your money from your dashboard.</li>
        <li><b>We ask for little now:</b> your business name, your phone and the area you work from.</li>
        <li><b>Later, for expensive items or a large payout,</b> we meet you and look at an ID or PACRA paper. We record that the check happened. We never store your ID number.</li>
        <li><b>You must own what you sell,</b> or have the owner's permission.</li>
      </ul>
      <p className="small muted" style={{ marginTop: -6 }}>
        <Link to="/about">Who we are, our contacts and what we do with your details →</Link>
      </p>

      <BigText label="Business name" value={f.business_name || ''} onChange={set('business_name')} required />
      <BigText label="Your name" value={f.full_name ?? profile?.full_name ?? ''} onChange={set('full_name')} required autoComplete="name" />
      <BigText label="Phone number" type="tel" inputMode="tel" value={f.phone ?? profile?.phone ?? ''} onChange={set('phone')} required autoComplete="tel" placeholder="e.g. 0977 123 456" />
      <BigText label="Town or area" value={f.location || ''} onChange={set('location')} required placeholder="e.g. Chilenje, Lusaka" />
      <BigText label="What do you sell?" value={f.description || ''} onChange={set('description')} required placeholder="e.g. Cakes and bread" />
      <BigText label="How should we pay you?" optional value={f.payout_info || ''} onChange={set('payout_info')} placeholder="Airtel / MTN number or bank" />

      <details>
        <summary>More about your business (optional)</summary>
        <div className="stack mt">
          <label className="big-field"><span className="big-label">Type of products</span><Select value={f.category} onChange={(v) => setF({ ...f, category: v })} options={DEPARTMENTS.map((d) => d.name)} placeholder="Choose" /></label>
          <BigText label="Can you deliver, or should we collect?" value={f.delivery_capability || ''} onChange={set('delivery_capability')} />
          <BigText label="Returns / refunds" value={f.return_policy || ''} onChange={set('return_policy')} />
          <BigText label="Facebook, Instagram or website" value={f.links || ''} onChange={set('links')} />
          <BigText label="Licences (if needed)" value={f.licenses || ''} onChange={set('licenses')} />
        </div>
      </details>

      {noAccountNote}
      {agreeBox}
      {sendButtons}
    </form>
  )
}

// Plain words for what went wrong. The same message whether or not the email
// has an account, so the form never reveals who is registered.
export function signInError(error) {
  const msg = String(error?.message || '')
  const status = Number(error?.status || 0)
  if (status === 429 || /rate|too many/i.test(msg)) return 'Too many attempts. Wait a minute, then try again.'
  if (/not confirmed/i.test(msg)) return 'This email is not confirmed yet. Open the link we emailed you, then sign in.'
  if (status === 0 || /fetch|network|failed to/i.test(msg) || status >= 500) return "We couldn't reach the server. Check your connection and try again."
  return 'Email or password is incorrect.'
}
