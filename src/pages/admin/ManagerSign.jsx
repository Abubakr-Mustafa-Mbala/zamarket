import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money } from '../../lib/format'
import { Loading, useToast } from '../../components/ui'
import { managerRates, managerSections, MANAGER_TICKS, MANAGER_CLOSING, MANAGER_GLANCE, DAYS_OFF, payDayText, allowanceText } from '../../lib/managerTerms'
import '../../office.css'

// The Marketing Manager reads the work agreement and signs it: they choose
// their day off, tick every box and type their full name. What they see here
// is exactly what is saved and printed in their PDF.
const day = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })

export default function ManagerSign({ onSigned }) {
  const toast = useToast()
  const { user, refresh } = useAuth()
  const [dayOff, setDayOff] = useState('')
  const [ticks, setTicks] = useState([])
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const { data: m, loading, error } = useData(async () => {
    const { data, error: e } = await supabase.from('managers').select('*').eq('user_id', user.id).maybeSingle()
    if (e) throw new Error(e.message)
    return data
  }, [user?.id])

  if (loading && !m) return <Loading shape="page" />
  if (error || !m) return <div className="card" role="alert"><strong>Your agreement could not load.</strong><p className="small muted">{error || 'Ask Abubakr to check your account.'}</p></div>

  const rates = { ...m.rates, pay_day: m.rates?.pay_day || 5 }
  const e = { day_off: dayOff, data_allowance: m.data_allowance, allowance_weekly: m.allowance_weekly }
  const sections = managerSections(e, rates)
  const allTicked = ticks.length === MANAGER_TICKS.length
  const ok = dayOff && allTicked && /\S+\s+\S+/.test(name.trim())
  const toggle = (t) => setTicks((x) => (x.includes(t) ? x.filter((y) => y !== t) : [...x, t]))

  const sign = async () => {
    setBusy(true)
    const final = { day_off: dayOff, data_allowance: m.data_allowance, allowance_weekly: m.allowance_weekly }
    const terms = {
      rates: managerRates(rates), sections: managerSections(final, rates), closing: MANAGER_CLOSING, glance: MANAGER_GLANCE,
      pay_day_text: payDayText(rates), allowance_text: allowanceText(m.allowance_weekly),
    }
    const { error: err } = await supabase.rpc('sign_manager_agreement', { p_day_off: dayOff, p_name: name.trim(), p_ticks: MANAGER_TICKS, p_terms: terms })
    setBusy(false)
    if (err) return toast(err.message, true)
    toast('Signed. Your copy is on its way to your email.')
    await refresh?.()
    onSigned?.()
  }

  let n = 0
  return (
    <div className="office ms">
      <section className="of-card ms-doc">
        <div className="of-body">
          <img className="ms-bis" src="/bismillah.png" alt="Bismillahir Rahmanir Rahim, wassalatu wassalamu ala Rasulillah" />
          <h1 className="ms-title">Work agreement</h1>
          <p className="ms-sub">No. {m.ref} · Marketing Manager</p>
          <div className="ms-boxes">
            <div><small>Salary</small><b>{money(m.salary)} a month</b><span>{payDayText(rates)}</span></div>
            <div><small>Data allowance</small><b>{money(m.data_allowance)} a month</b><span>{allowanceText(m.allowance_weekly)}</span></div>
            <div><small>Starts</small><b>{day(m.start_date)}</b><span>Remote, flexible hours</span></div>
          </div>

          <h2>Your shares of sales</h2>
          <table className="of-table ms-rates"><thead><tr><th>When the sale</th><th>You earn</th><th>Example</th></tr></thead>
            <tbody>{managerRates(rates).map((r) => <tr key={r.when}><td><b>{r.when}</b></td><td>{r.share}</td><td className="muted">{r.example}</td></tr>)}</tbody></table>

          {sections.map((sec) => (
            <div key={sec.title}>
              <h2>{sec.title}</h2>
              <ol className="ms-list" start={n + 1}>{sec.items.map((t) => { n += 1; return <li key={n}>{t}</li> })}</ol>
            </div>
          ))}
          <blockquote className="ms-closing">{MANAGER_CLOSING}<span>Abubakr Mustafa Mbala, Managing Director</span></blockquote>
        </div>
      </section>

      <section className="of-card ms-sign">
        <header><h3>Sign</h3><span>Your copy is emailed to you as a PDF</span></header>
        <div className="of-body">
          <label className="ms-field"><span>Your day off each week</span>
            <select className="input" value={dayOff} onChange={(ev) => setDayOff(ev.target.value)}>
              <option value="">Choose a day</option>
              {DAYS_OFF.map((d) => <option key={d} value={d}>{d}</option>)}
            </select>
          </label>
          <div className="ms-ticks">
            {MANAGER_TICKS.map((t) => (
              <label key={t} className={ticks.includes(t) ? 'on' : ''}><input type="checkbox" checked={ticks.includes(t)} onChange={() => toggle(t)} /><span>{t}</span></label>
            ))}
          </div>
          <label className="ms-field"><span>Type your full name</span>
            <input className="input" value={name} onChange={(ev) => setName(ev.target.value)} placeholder="First and last name" autoComplete="name" />
          </label>
          <button type="button" className="btn primary ms-go" disabled={!ok || busy} onClick={sign}>{busy ? 'Signing…' : 'Sign the agreement'}</button>
          {!ok && <p className="small muted">{!dayOff ? 'Choose your day off, ' : ''}{!allTicked ? 'tick every box, ' : ''}{!/\S+\s+\S+/.test(name.trim()) ? 'type your full name, ' : ''}then sign.</p>}
        </div>
      </section>
    </div>
  )
}
