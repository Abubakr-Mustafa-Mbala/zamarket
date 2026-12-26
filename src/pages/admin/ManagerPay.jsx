import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money, date } from '../../lib/format'
import { downloadDoc } from '../../lib/docDownload'
import { Loading, Modal, Field, Input, Select, useToast } from '../../components/ui'

// Money → Marketing Manager: make someone the manager, see what they are owed
// (salary, data allowance, ready shares of sales) and pay it with one
// numbered statement. Every figure comes from manager_payroll (SQL 84).
const METHODS = ['Airtel Money', 'MTN Mobile Money', 'Zamtel Money', 'Bank transfer', 'Cash']
const VIA = { direct: 'Our marketing', affiliate: 'Via affiliate', car_direct: 'Car, our marketing', car_affiliate: 'Car, via affiliate', refund: 'Refunded sale' }
const monthName = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
const dayName = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
const monthStart = (offset = 0) => { const t = new Date(); return new Date(Date.UTC(t.getFullYear(), t.getMonth() + offset, 1)).toISOString().slice(0, 10) }

export default function ManagerPay() {
  const { isFounder } = useAuth()
  const [month, setMonth] = useState(monthStart(-1))
  const [making, setMaking] = useState(false)
  const { data, loading, error, reload } = useData(async () => {
    const { data: d, error: e } = await supabase.rpc('manager_payroll', { p_month: month })
    if (e) throw new Error(/manager_payroll|schema cache/i.test(e.message) ? 'Run SQL 84 in Supabase to switch this on.' : e.message)
    // What is due this week, and when the next part falls due.
    const { data: due } = await supabase.rpc('manager_allowance_due')
    const state = Object.fromEntries((due || []).map((x) => [x.user_id, x]))
    return { ...d, managers: (d?.managers || []).map((m) => ({ ...m, allowance: state[m.user_id] || null })) }
  }, [month])
  if (!isFounder) return <p className="muted">Only Abubakr can see the manager's pay.</p>
  if (loading && !data) return <Loading />
  if (error) return <div className="card" role="alert"><strong>Could not load.</strong><p className="small muted">{error}</p></div>
  const list = data?.managers || []
  const current = list.find((m) => m.status !== 'ended')
  return (
    <div className="stack">
      <div className="row between wrap">
        <p className="small muted">Salary, data allowance and shares of sales for the Marketing Manager, as in the signed work agreement. Each payment is emailed to them as a numbered statement, with a copy to hello@zamarket.shop.</p>
        {!current && <button type="button" className="btn primary" onClick={() => setMaking(true)}>Make Marketing Manager</button>}
      </div>
      {list.length === 0 && <section className="card"><p className="muted">No Marketing Manager yet. Tap "Make Marketing Manager", find their account, and set the start date, salary and data allowance. They sign the agreement when they next log in.</p></section>}
      {list.map((m) => <ManagerCard key={m.user_id} m={m} month={month} setMonth={setMonth} reload={reload} />)}
      {making && <MakeManager onClose={() => setMaking(false)} onDone={() => { setMaking(false); reload() }} />}
    </div>
  )
}

function ManagerCard({ m, month, setMonth, reload }) {
  const toast = useToast()
  const [pay, setPay] = useState(null)
  const [ending, setEnding] = useState(false)
  const get = async (type, id) => { try { await downloadDoc(type, { id }) } catch (e) { toast(e.message, true) } }
  const allowanceDue = Number(m.data_allowance) > 0
  // Only what has fallen due. Once it is paid there is nothing to press until
  // the next week starts.
  const parts = m.allowance?.due || []
  const part = parts[0] || null
  const partText = part ? `Data allowance for ${monthName(part.month)}${part.week ? `, week ${part.week}` : ''}` : ''
  const status = { invited: 'Waiting for their signature', active: 'Signed', ended: 'Ended' }[m.status]
  return (
    <section className="card stack">
      <div className="row between wrap">
        <div><h3>{m.name}</h3><p className="small muted">Marketing Manager · {m.ref} · {status}{m.agreed_at ? ` ${date(m.agreed_at)}` : ''} · starts {date(m.start_date)}{m.day_off ? ` · day off ${m.day_off}` : ''}</p></div>
        <div className="btn-row">
          {m.agreed_at && <button type="button" className="btn sm" onClick={() => get('employment', m.user_id)}>Agreement PDF</button>}
        </div>
      </div>
      {m.status === 'invited' ? (
        <p className="small">They see the agreement the next time they log in. Salary {money(m.salary)} a month, data allowance {money(m.data_allowance)}{m.allowance_weekly ? ' in weekly parts' : ' a month'}.</p>
      ) : (
        <>
          <div className="mp-grid">
            <div className="mp-box">
              <small>Salary</small>
              <Select value={month} onChange={setMonth}>{[0, -1, -2, -3].map((o) => <option key={o} value={monthStart(o)}>{monthName(monthStart(o))}</option>)}</Select>
              <b>{money(m.salary_due)}</b>
              <span>{m.salary_paid ? `Paid, ${m.salary_paid}` : Number(m.salary_due) < Number(m.salary) && Number(m.salary_due) > 0 ? 'For the days worked' : 'Due on the 5th of the next month'}</span>
              <button type="button" className="btn sm primary" disabled={!!m.salary_paid || !(Number(m.salary_due) > 0)} onClick={() => setPay({ kind: 'salary', text: `Salary for ${monthName(month)}: ${money(m.salary_due)}` })}>{m.salary_paid ? 'Paid' : 'Pay salary'}</button>
            </div>
            {part && (
              <div className="mp-box">
                <small>Data allowance</small>
                <b>{money(m.allowance.amount)}</b>
                <span>{parts.length > 1 ? `${parts.length} ${m.allowance_weekly ? 'weeks' : 'months'} to pay` : m.allowance_weekly ? 'To pay this week' : 'To pay this month'}</span>
                <button type="button" className="btn sm primary" onClick={() => setPay({ kind: 'allowance', part, text: partText })}>Pay {money(m.allowance.amount)}</button>
              </div>
            )}
            <div className="mp-box">
              <small>Shares of sales</small>
              <b>{money(m.shares_ready)}</b>
              <span>{m.shares_requested ? 'They asked for it' : 'Ready to pay'} · {money(m.shares_waiting)} waiting on delivery</span>
              <button type="button" className="btn sm" disabled={!(Number(m.shares_ready) > 0)} onClick={() => setPay({ kind: 'shares', text: `Ready shares of sales: ${money(m.shares_ready)}` })}>Pay shares</button>
            </div>
          </div>
          {allowanceDue && !part && <p className="small muted">{m.allowance ? `Data allowance is paid.${m.allowance.next ? ` The next one is on ${dayName(m.allowance.next)}.` : ''}` : 'The data allowance could not be checked. Open this page again.'}</p>}
          {(Number(m.shares_ready) > 0 || part) && !m.salary_paid && Number(m.salary_due) > 0 && (
            <button type="button" className="btn primary mp-all" onClick={() => setPay({ kind: 'all', part, text: `Everything due: salary for ${monthName(month)}${part ? ', the data allowance' : ''}${Number(m.shares_ready) > 0 ? ' and the ready shares' : ''}, on one statement.` })}>Pay everything due together</button>
          )}
          {m.shares.length > 0 && (
            <details className="mp-details"><summary>Every share ({m.shares.length})</summary>
              <div className="mini-table">{m.shares.map((s) => (
                <div key={s.id} className="mini-row"><span className="grow"><strong>{s.label}</strong><span className="tiny muted">{VIA[s.via]}{s.pct ? `, ${s.pct}%` : ''} · {date(s.at)}</span></span><span className="strong money">{money(s.amount)}</span><span className="tiny muted">{s.status}</span></div>
              ))}</div>
            </details>
          )}
          {m.payments.length > 0 && (
            <div className="mini-table">{m.payments.map((p) => (
              <div key={p.id} className="mini-row"><span className="grow"><strong>{p.number}</strong><span className="tiny muted">{date(p.paid_at)} · {p.method}</span></span><span className="strong money">{money(p.total)}</span><button type="button" className="btn sm" onClick={() => get('mpay', p.id)}>PDF</button></div>
            ))}</div>
          )}
        </>
      )}
      {m.status !== 'ended' && (
        <details className="mp-danger"><summary>Ending the agreement</summary>
          <p className="small muted">Only if the work is really ending. You will be asked to type their name to confirm.</p>
          <button type="button" className="btn sm ghost" onClick={() => setEnding(true)}>End agreement…</button>
        </details>
      )}
      {pay && <PayManager m={m} month={month} ask={pay} onClose={() => setPay(null)} onPaid={reload} />}
      {ending && <EndManager m={m} onClose={() => setEnding(false)} onDone={() => { setEnding(false); reload() }} />}
    </section>
  )
}

function PayManager({ m, month, ask, onClose, onPaid }) {
  const toast = useToast()
  const [method, setMethod] = useState(METHODS[0])
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const cash = method === 'Cash'
  const all = ask.kind === 'all'
  const allowance = (all || ask.kind === 'allowance') && ask.part
  const go = async () => {
    setBusy(true)
    const { data, error } = await supabase.rpc('pay_manager', {
      p_user: m.user_id,
      p_salary_month: all || ask.kind === 'salary' ? month : null,
      p_allowance_month: allowance ? ask.part.month : null,
      p_allowance_week: allowance ? ask.part.week ?? null : null,
      p_shares: (all && Number(m.shares_ready) > 0) || ask.kind === 'shares',
      p_method: method, p_reference: cash ? null : reference.trim() || null,
    })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast(`Paid ${money(data.total)}. Statement ${data.number}${data.emailed ? ' emailed to them' : ' saved'}`)
    onPaid(); onClose()
  }
  return (
    <Modal title="Mark as paid" onClose={onClose}>
      <div className="stack-sm">
        <p>You have sent {m.name}: {ask.text}</p>
        <Field label="How did you send it?"><Select value={method} onChange={setMethod}>{METHODS.map((x) => <option key={x}>{x}</option>)}</Select></Field>
        {!cash && <Field label="Transaction reference (optional)" hint="From the confirmation message, if you have it. It goes on their pay statement."><Input value={reference} onChange={setReference} placeholder="e.g. MP241215.1142.A1" /></Field>}
        <p className="tiny muted">Paid items cannot be changed. A numbered pay statement is emailed to them as a PDF.</p>
        <div className="btn-row"><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? 'Saving…' : 'Mark as paid'}</button></div>
      </div>
    </Modal>
  )
}

function MakeManager({ onClose, onDone }) {
  const toast = useToast()
  const [q, setQ] = useState('')
  const [found, setFound] = useState(null)
  const [who, setWho] = useState(null)
  const [f, setF] = useState({ start: monthStart(1), salary: '500', allowance: '', weekly: 'monthly' })
  const [busy, setBusy] = useState(false)
  const search = async () => {
    const { data, error } = await supabase.rpc('find_manager_candidate', { p_q: q })
    if (error) return toast(error.message, true)
    setFound(data || [])
  }
  const go = async () => {
    setBusy(true)
    const { error } = await supabase.rpc('make_manager', { p_user: who.id, p_start: f.start, p_salary: Number(f.salary), p_allowance: Number(f.allowance) || 0, p_weekly: f.weekly === 'weekly' })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast(`${who.full_name || 'They'} will see the agreement when they next log in.`)
    onDone()
  }
  return (
    <Modal title="Make Marketing Manager" onClose={onClose}>
      <div className="stack-sm">
        {!who ? (
          <>
            <Field label="Find their account" hint="Their email, phone or store name."><div className="row"><Input value={q} onChange={setQ} placeholder="e.g. 0977 or their store" /><button type="button" className="btn" onClick={search} disabled={q.trim().length < 3}>Find</button></div></Field>
            {found && (found.length ? found.map((p) => (
              <button type="button" key={p.id} className="mp-person" onClick={() => setWho(p)}><b>{p.full_name || p.email}</b><span>{[p.store, p.email, p.phone, p.role].filter(Boolean).join(' · ')}</span></button>
            )) : <p className="small muted">No account found. They need to sign up on zamarket.shop first.</p>)}
          </>
        ) : (
          <>
            <p><b>{who.full_name || who.email}</b>{who.store ? ` · keeps their store ${who.store}` : ''}</p>
            <Field label="Start date"><Input type="date" value={f.start} onChange={(v) => setF({ ...f, start: v })} /></Field>
            <Field label="Salary a month (K)" hint="Paid on the 5th of the next month."><Input type="number" value={f.salary} onChange={(v) => setF({ ...f, salary: v })} /></Field>
            <Field label="Data allowance a month (K)"><Input type="number" value={f.allowance} onChange={(v) => setF({ ...f, allowance: v })} placeholder="e.g. 100" /></Field>
            <Field label="Allowance paid"><Select value={f.weekly} onChange={(v) => setF({ ...f, weekly: v })}><option value="monthly">At the start of each month</option><option value="weekly">In 4 weekly parts</option></Select></Field>
            <p className="tiny muted">Their account switches to the manager workspace. They read the agreement, choose their day off, tick the boxes and type their name to sign. They can still run their store from the Manager / My store switch.</p>
            <div className="btn-row"><button type="button" className="btn" onClick={() => setWho(null)}>Back</button><button type="button" className="btn primary" disabled={busy || !f.start || !(Number(f.salary) >= 0)} onClick={go}>{busy ? 'Saving…' : 'Send the agreement'}</button></div>
          </>
        )}
      </div>
    </Modal>
  )
}

function EndManager({ m, onClose, onDone }) {
  const toast = useToast()
  const [reason, setReason] = useState('')
  const [typed, setTyped] = useState('')
  const [sure, setSure] = useState(false)
  const [busy, setBusy] = useState(false)
  const first = String(m.name || '').trim().split(/\s+/)[0] || 'END'
  const ok = sure && reason.trim().length >= 4 && typed.trim().toLowerCase() === first.toLowerCase()
  const go = async () => {
    if (!ok) return
    setBusy(true)
    const { error } = await supabase.rpc('end_manager', { p_user: m.user_id, p_reason: reason })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast('Agreement ended. Their account is back to a seller account.')
    onDone()
  }
  return (
    <Modal title={`End ${m.name}'s agreement?`} onClose={onClose}>
      <div className="stack-sm">
        <p><b>This cannot be undone.</b> {m.name}'s account goes back to a seller account and the manager workspace closes for them. To bring them back later, you would send a new agreement for them to sign again.</p>
        <p className="small muted">Salary to the last day worked and every share already earned stay owed, and still show here to pay.</p>
        <Field label="Reason" hint="Required. It is kept with the record."><textarea className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label={`Type ${first} to confirm`}><Input value={typed} onChange={setTyped} placeholder={first} autoComplete="off" /></Field>
        <label className="row small"><input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> I am sure the work is ending</label>
        <div className="btn-row"><button type="button" className="btn primary" onClick={onClose}>Keep the agreement</button><button type="button" className="btn danger" disabled={busy || !ok} onClick={go}>{busy ? 'Ending…' : 'End the agreement'}</button></div>
      </div>
    </Modal>
  )
}
