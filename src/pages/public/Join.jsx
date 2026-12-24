import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { Loading } from '../../components/ui'
import CreateAccount from '../../components/CreateAccount'
import { GoogleMark } from './Auth'

// The personal link sent to someone who applied on the website without an
// account and has been approved: they make their login, tick the rules, and
// land in their dashboard. No second application.
export default function Join() {
  const { code = '' } = useParams()
  const { user, loading, refresh } = useAuth()
  const nav = useNavigate()
  const [info, setInfo] = useState(null)
  const [terms, setTerms] = useState('')
  const [agree, setAgree] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)

  useEffect(() => {
    let live = true
    supabase.rpc('partner_invite_info', { p_code: code }).then(({ data, error: e }) => {
      if (live) setInfo(e ? { found: false } : data || { found: false })
    })
    return () => { live = false }
  }, [code, user?.id])

  const vendor = info?.kind === 'vendor'
  useEffect(() => {
    if (!info?.found) return
    supabase.from('settings').select('value').eq('key', vendor ? 'vendor_terms' : 'reseller_terms').maybeSingle()
      .then(({ data }) => setTerms(typeof data?.value === 'string' ? data.value : ''))
  }, [info?.found, vendor])

  if (loading || !info) return <Loading />

  const dash = vendor ? '/vendor' : '/sell'
  const what = vendor ? 'seller' : 'affiliate'
  const loginPath = `/login?next=${encodeURIComponent(`/join/${code}`)}`

  if (!info.found || (info.used && !info.mine) || info.expired) return (
    <div className="wizard">
      <div className="card stack-sm">
        <strong>{!info.found ? 'This link is not valid' : info.expired ? 'This link has expired' : 'This link has already been used'}</strong>
        <p className="small muted">Message ZaMarket on WhatsApp and we will send you a new one. If you already made your login, just sign in.</p>
        <Link className="btn primary block" to="/login">Sign in</Link>
      </div>
    </div>
  )

  if (info.used && info.mine) return (
    <div className="wizard">
      <div className="done-card"><div className="done-tick">✓</div><div className="strong">You're all set</div></div>
      <Link className="btn big primary block" to={dash}>Open my dashboard</Link>
    </div>
  )

  // Straight to Google and straight back to this link.
  const google = async () => {
    setOpening(true); setError('')
    const { error: e } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}${loginPath}`, queryParams: { prompt: 'select_account' } },
    })
    if (e) { setOpening(false); setError('Google did not open. Check your connection and try again.') }
  }

  const finish = async () => {
    setBusy(true); setError('')
    const { error: e } = await supabase.rpc('claim_partner_invite', { p_code: code, p_agree: agree })
    if (e) { setBusy(false); setError(e.message); return }
    await refresh()
    nav(dash, { replace: true })
  }

  return (
    <div className="wizard">
      <div className="done-card">
        <div className="done-tick">✓</div>
        <div className="strong">{info.first_name ? `${info.first_name}, you're approved` : "You're approved"}</div>
        <div className="small">You're now a ZaMarket {what}. One last step: make your login, so your {vendor ? 'shop' : 'links and earnings'} are kept safe.</div>
      </div>

      <div className="card stack-sm">
        <div className={`join-step${user ? ' done' : ''}`}>
          <b>1. Make your login</b>
          {user
            ? <p className="small muted">Signed in as {user.email}. <Link to={loginPath} onClick={() => supabase.auth.signOut()}>Use a different account</Link></p>
            : <>
              <p className="small muted">If you have Gmail, use Google. Any other email, such as iCloud, works too.</p>
              <button type="button" className="btn google block" onClick={google} disabled={opening}><GoogleMark />{opening ? 'Opening Google…' : 'Continue with Google'}</button>
              <div className="auth-or"><span>no Gmail? use your email</span></div>
              <CreateAccount back={`/join/${code}`} name={info.first_name || ''} onGoogle={google} onSignIn={() => nav(loginPath)} />
              <p className="small muted">Already have a ZaMarket account? <Link to={loginPath}>Sign in</Link></p>
            </>}
        </div>
        <div className={`join-step${user ? '' : ' wait'}`}>
          <b>2. Agree to the rules and open your dashboard</b>
          <label className="check big-check">
            <input type="checkbox" checked={agree} disabled={!user} onChange={(e) => setAgree(e.target.checked)} />
            <span>
              I agree to the {what} rules.{' '}
              <details style={{ display: 'inline' }}>
                <summary style={{ display: 'inline' }}>Read them</summary>
                <span className="small muted" style={{ display: 'block', marginTop: 6, whiteSpace: 'pre-wrap' }}>{terms || 'Loading the rules…'}</span>
              </details>
            </span>
          </label>
          {error && <p className="small" role="alert" style={{ color: 'var(--bad)' }}>{error}</p>}
          <button type="button" className="btn big primary block" disabled={!user || !agree || busy} onClick={finish}>
            {busy ? 'Opening…' : 'Open my dashboard'}
          </button>
        </div>
      </div>
      <p className="tiny muted">You do not need to apply again. This link is only for you; please do not share it.</p>
    </div>
  )
}
