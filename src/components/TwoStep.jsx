import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

// Two-step sign-in with an authenticator app (Google Authenticator, Microsoft
// Authenticator, Authy…). Once it is on, the database itself refuses admin
// work from a session that has not entered a code (see SQL 66), so a stolen
// password or Google account is not enough on its own.
export default function TwoStep() {
  const [factors, setFactors] = useState(null)
  const [setup, setSetup] = useState(null) // { id, qr, secret }
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState('')
  const [err, setErr] = useState('')

  const load = async () => {
    const { data, error } = await supabase.auth.mfa.listFactors()
    if (error) { setErr('Could not check two-step sign-in. Refresh the page.'); return }
    setFactors(data?.totp || [])
  }
  useEffect(() => { load() }, [])

  const verified = (factors || []).filter((f) => f.status === 'verified')

  const start = async () => {
    setBusy(true); setErr(''); setMsg('')
    // Half-finished set-ups from earlier get in the way of a new one.
    const { data } = await supabase.auth.mfa.listFactors()
    for (const f of (data?.all || []).filter((x) => x.status !== 'verified')) {
      await supabase.auth.mfa.unenroll({ factorId: f.id })
    }
    const { data: en, error } = await supabase.auth.mfa.enroll({ factorType: 'totp', friendlyName: `ZaMarket ${new Date().toISOString().slice(0, 16)}` })
    setBusy(false)
    if (error) { setErr('Could not start the set-up. Check that two-step sign-in is enabled in Supabase, then try again.'); return }
    setSetup({ id: en.id, qr: en.totp.qr_code, secret: en.totp.secret })
  }

  const confirm = async (e) => {
    e.preventDefault()
    const c = code.replace(/\D/g, '')
    if (c.length !== 6 || busy) return
    setBusy(true); setErr('')
    // Challenge, then verify, so a failure says which step went wrong.
    const ch = await supabase.auth.mfa.challenge({ factorId: setup.id })
    if (ch.error) {
      setBusy(false)
      setErr(/not found|factor/i.test(ch.error.message)
        ? 'This set-up was replaced by a newer one (opened in another window or tab). Refresh this page, tap Turn on once, and scan the new code.'
        : `Could not check the code: ${ch.error.message}`)
      setCode(''); return
    }
    const { error } = await supabase.auth.mfa.verify({ factorId: setup.id, challengeId: ch.data.id, code: c })
    setBusy(false)
    if (error) {
      const m = String(error.message || '')
      setErr(/invalid|incorrect|expired|code/i.test(m)
        ? `That code did not match (${m}). Check the phone's date and time are set to automatic, then type the newest code.`
        : `Could not turn it on: ${m}`)
      setCode(''); return
    }
    setSetup(null); setCode('')
    setMsg('Two-step sign-in is on. From now on you will be asked for a code from the app when you sign in.')
    load()
  }

  const turnOff = async (id) => {
    setBusy(true); setErr('')
    const { error } = await supabase.auth.mfa.unenroll({ factorId: id })
    setBusy(false)
    if (error) { setErr('Turning it off needs a fresh code. Sign out, sign in again with your code, then try.'); return }
    setMsg('Two-step sign-in is off for this device.')
    load()
  }

  return (
    <section className="card stack-sm two-step">
      <h3>Two-step sign-in</h3>
      <p className="small muted">
        After your password or Google, you also type a 6-digit code from an authenticator app on your phone.
        Someone who steals your password still cannot open the admin side, see customer details or move money.
      </p>
      {factors === null && !err && <p className="small muted">Checking…</p>}
      {verified.length > 0 && !setup && (
        <div className="stack-sm">
          <p className="small"><b>On.</b> {verified.length === 1 ? 'One phone is set up.' : `${verified.length} phones are set up.`}</p>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
            <button type="button" className="btn sm" onClick={start} disabled={busy}>Add a second phone</button>
            {verified.map((f) => (
              <button key={f.id} type="button" className="btn ghost sm" onClick={() => turnOff(f.id)} disabled={busy}>
                Remove {f.friendly_name || 'this phone'}
              </button>
            ))}
          </div>
        </div>
      )}
      {factors && verified.length === 0 && !setup && (
        <button type="button" className="btn primary" onClick={start} disabled={busy}>{busy ? 'Starting…' : 'Turn on two-step sign-in'}</button>
      )}
      {setup && (
        <form className="stack-sm two-step-setup" onSubmit={confirm}>
          <ol className="small">
            <li>Install an authenticator app on your phone (Google Authenticator or Microsoft Authenticator, both free).</li>
            <li>In the app, tap <b>+</b> and scan this code.</li>
            <li>Type the 6-digit code the app shows.</li>
          </ol>
          <img className="two-step-qr" src={setup.qr} alt="QR code to scan with your authenticator app" width="180" height="180" />
          <p className="tiny muted">Can't scan? Type this key into the app instead:</p>
          <code className="two-step-secret">{setup.secret}</code>
          <p className="tiny muted">
            Write this key down and keep it somewhere safe and offline. If you lose your phone, adding this key to a new phone gets you back in.
          </p>
          <div className="field">
            <label htmlFor="two-step-code">6-digit code</label>
            <input id="two-step-code" className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={8}
              value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" />
          </div>
          <div className="row" style={{ gap: 8 }}>
            <button className="btn primary" disabled={busy || code.replace(/\D/g, '').length !== 6}>{busy ? 'Checking…' : 'Confirm and turn on'}</button>
            <button type="button" className="btn ghost" onClick={() => { setSetup(null); setCode('') }}>Cancel</button>
          </div>
        </form>
      )}
      {msg && <p className="small" aria-live="polite">{msg}</p>}
      {err && <p className="small bad" role="alert">{err}</p>}
    </section>
  )
}

// The code screen. Shown instead of the site whenever the signed-in account
// has two-step sign-in on but this session has not entered a code yet.
export function CodeScreen({ onDone, onSignOut }) {
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  const submit = async (e) => {
    e.preventDefault()
    const c = code.replace(/\D/g, '')
    if (c.length !== 6 || busy) return
    setBusy(true); setErr('')
    const { data } = await supabase.auth.mfa.listFactors()
    const factor = (data?.totp || []).find((f) => f.status === 'verified')
    if (!factor) { setBusy(false); onDone(); return }
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code: c })
    setBusy(false)
    if (error) {
      setCode('')
      setErr(/rate|too many/i.test(error.message || '') ? 'Too many tries. Wait a minute, then try again.' : 'That code did not match. Use the newest code in the app.')
      return
    }
    onDone()
  }

  return (
    <div className="auth-wrap">
      <form className="card auth-card stack" onSubmit={submit}>
        <h1>Enter your code</h1>
        <p className="small muted">Open your authenticator app and type the 6-digit code for ZaMarket.</p>
        <div className="field">
          <label htmlFor="mfa-code">6-digit code</label>
          <input id="mfa-code" className="input mfa-code" inputMode="numeric" autoComplete="one-time-code" maxLength={8}
            autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="123456" />
        </div>
        <p className="small bad auth-error" role="alert" aria-live="assertive">{err}</p>
        <button className="btn primary block" disabled={busy || code.replace(/\D/g, '').length !== 6}>
          {busy ? <><span className="btn-spin" aria-hidden="true" /> Checking…</> : 'Continue'}
        </button>
        <button type="button" className="btn ghost block" onClick={onSignOut}>Sign out</button>
      </form>
    </div>
  )
}
