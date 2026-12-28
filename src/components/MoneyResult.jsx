import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/useData'
import { useAuth } from '../lib/auth'
import { money, n } from '../lib/format'
import { Loading, Modal, Field, Input, useToast } from './ui'
import { moneyRules } from '../lib/moneyRules'
import '../office.css'
import '../money.css'

// "Are we making money?" One answer, then the sum behind it, line by line.
// Tap a line to see the rule and the sales it came from.
const pad = (x) => String(x).padStart(2, '0')
const isoDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export function period(which, now = new Date()) {
  if (which === 'all') return { from: '2026-01-01', to: isoDay(now), name: 'since we started' }
  const first = new Date(now.getFullYear(), now.getMonth() + (which === 'last' ? -1 : 0), 1); const end = new Date(first.getFullYear(), first.getMonth() + 1, 0)
  return { from: isoDay(first), to: isoDay(end), name: `in ${first.toLocaleDateString('en-GB', { month: 'long' })}` }
}
const signed = (v) => (v < 0 ? `-${money(Math.abs(v))}` : money(v))
const short = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

export default function MoneyResult({ stamp = 0, onCost }) {
  const { settings } = useAuth()
  const [which, setWhich] = useState('this')
  const [edit, setEdit] = useState(null)
  const p = period(which)
  const { data, error, reload } = useData(async () => { const { data: d, error: e } = await supabase.rpc('money_result', { p_from: p.from, p_to: p.to }); if (e) throw new Error(e.message); return d }, [p.from, p.to, stamp])
  const tabs = <div className="of-seg" role="tablist" aria-label="Which month">{[['this', 'This month'], ['last', 'Last month'], ['all', 'All']].map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={which === v} className={which === v ? 'on' : ''} onClick={() => setWhich(v)}>{l}</button>)}</div>
  if (error) return <div role="alert"><p>The money did not load.</p><button type="button" className="btn sm" onClick={reload}>Try again</button></div>
  if (!data) return <Loading />
  const t = data.totals || {}; const result = n(data.result); const rules = {}; moneyRules(settings).forEach(([k, , why]) => { rules[k] = rules[k] || why })
  const from = (test) => (data.sales || []).flatMap((s) => { const a = s.parts.filter(test).reduce((x, y) => x + n(y.amount), 0); return a ? [[s, a]] : [] })
  const bonusWhy = moneyRules(settings).filter(([k]) => k === 'bonus').map(([, a, b]) => `${a}: ${b}`).join(' ')
  const line = (key, label, amount, why, list) => amount ? (
    <details key={key} className="mr-line"><summary><span>{label}</span><b>-{money(amount)}</b></summary><p>{why}</p>{list.map(([s, a]) => <Link key={s.id} to={`/admin/orders/${s.id}`}><span>#{s.number} {s.items}</span><b>{money(a)}</b></Link>)}</details>
  ) : null
  const costs = data.costs || []; const noted = costs.some((c) => c.kind === 'ads' || c.kind === 'cost')
  const kinds = costs.reduce((m, c) => { const k = c.name; (m[k] = m[k] || []).push(c); return m }, {})
  return (
    <div className="mr">
      {tabs}
      <div className="mr-big">
        <b className={result >= 0 ? 'ok' : 'bad'}>{signed(result)}</b>
        <p>{result > 0 ? `Yes. ZaMarket made ${money(result)} ${p.name}, after every cost below.` : result === 0 && !n(t.orders) ? `No sales and no costs ${p.name}.` : `Not yet. ZaMarket kept ${money(data.kept)} from sales, but spent ${money(data.spent)} ${p.name}.`}</p>
      </div>
      <div className="mr-sum">
        <details className="mr-line"><summary><span>Customers paid us</span><b>{money(t.paid)}</b></summary><p>{n(t.orders)} finished sale{n(t.orders) === 1 ? '' : 's'} {p.name}.</p>{(data.sales || []).map((s) => <Link key={s.id} to={`/admin/orders/${s.id}`}><span>#{s.number} {s.items}</span><b>{money(s.total)}</b></Link>)}</details>
        {line('seller', 'Went to sellers', n(t.seller), rules.seller, from((x) => x.who === 'seller' && !x.bonus))}
        {line('affiliate', 'Went to affiliates', n(t.affiliate), rules.affiliate, from((x) => x.who === 'affiliate' && !x.bonus))}
        {line('bonus', 'Bonuses', n(t.bonus), bonusWhy, from((x) => x.bonus))}
        {line('friend', 'Customers who brought a friend', n(t.friend), rules.friend, from((x) => x.who === 'friend'))}
        {line('manager', "Manager's share of sales", n(t.manager), rules.manager, from((x) => x.who === 'manager'))}
        {line('cost', 'Cost of our own goods', n(t.cost), 'What we paid for goods that belong to ZaMarket.', from((x) => x.who === 'cost'))}
        {line('fund', 'Put aside for delivery', n(t.fund), rules.fund, from((x) => x.who === 'fund'))}
        {n(data.cars) !== 0 && <div className="mr-flat"><span>Car commissions we kept</span><b>{money(data.cars)}</b></div>}
        <div className="mr-flat strong"><span>ZaMarket kept</span><b>{money(data.kept)}</b></div>
        {Object.entries(kinds).map(([name, list]) => (
          <details key={name} className="mr-line"><summary><span>{name}</span><b>-{money(list.reduce((a, c) => a + n(c.amount), 0))}</b></summary>
            {list.map((c, i) => <div key={i} className="mr-cost"><span>{[c.note, c.at ? short(c.at) : c.month ? new Date(`${c.month}T12:00:00`).toLocaleDateString('en-GB', { month: 'long' }) : '', c.paid ? 'paid' : c.due ? `to pay on ${short(c.due)}` : 'not paid yet'].filter(Boolean).join(', ')}</span><b>{money(c.amount)}</b>{c.id && !c.auto && <button type="button" className="btn sm" onClick={() => setEdit(c)}>Change</button>}</div>)}
          </details>
        ))}
        <div className="mr-flat total"><span>Left for ZaMarket</span><b className={result >= 0 ? 'ok' : 'bad'}>{signed(result)}</b></div>
      </div>
      {!noted && <p className="mr-note">No adverts, website or other costs are recorded {p.name}. If you spent on any, add it, or this looks better than it is.</p>}
      {n(data.fund?.balance) < 0 && <p className="mr-note">The delivery fund is short by {money(Math.abs(n(data.fund.balance)))}. {data.fund.open_trips?.length ? <>It counts {money(data.fund.assumed)} for each trip with no cost recorded. Open {data.fund.open_trips.slice(0, 4).map((o, i) => <span key={o.id}>{i ? ', ' : ''}<Link to={`/admin/orders/${o.id}`}>#{o.number}</Link></span>)} and enter the real cost.</> : 'Trips cost more than sales put aside.'}</p>}
      <button type="button" className="btn" onClick={onCost}>Add a cost</button>
      {edit && <CostBox cost={edit} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload() }} />}
    </div>
  )
}

const FOR = [['ads', 'Adverts'], ['software', 'Website and tools'], ['fuel', 'Fuel'], ['transport', 'Transport'], ['airtime', 'Airtime and data'], ['packaging', 'Packaging'], ['other', 'Something else']]
export function CostBox({ cost, onClose, onSaved }) {
  const toast = useToast(); const { user } = useAuth()
  const [what, setWhat] = useState(cost ? '' : 'ads'); const [amount, setAmount] = useState(cost ? String(cost.amount) : ''); const [note, setNote] = useState(cost?.note || ''); const [on, setOn] = useState(cost?.at || isoDay(new Date())); const [busy, setBusy] = useState(false)
  const save = async (e) => {
    e.preventDefault(); if (!(Number(amount) >= 0) || amount === '') return toast('Type how much it was', true)
    setBusy(true)
    const table = cost ? (cost.kind === 'ads' ? 'marketing_spend' : 'expenses') : what === 'ads' ? 'marketing_spend' : 'expenses'; const words = table === 'expenses' ? { description: note || null } : { notes: note || null }
    const { error } = cost ? await supabase.from(table).update({ amount: Number(amount), spent_on: on, ...words }).eq('id', cost.id)
      : await supabase.from(table).insert({ amount: Number(amount), spent_on: on, ...words, ...(table === 'expenses' ? { category: what, created_by: user?.id } : { source: 'facebook_ad' }) })
    setBusy(false); if (error) return toast(error.message, true)
    toast('Saved'); onSaved(); return undefined
  }
  return (
    <Modal title={cost ? `Change this cost: ${cost.name}` : 'Add a cost'} onClose={onClose}>
      <form onSubmit={save} className="stack">
        {!cost && <div className="ap-picks">{FOR.map(([v, l]) => <button key={v} type="button" className={what === v ? 'on' : ''} aria-pressed={what === v} onClick={() => setWhat(v)}>{l}</button>)}</div>}
        <Field label="How much, in kwacha?" hint={cost ? 'Recorded by mistake? Make it 0.' : undefined}><Input money value={amount} onChange={setAmount} required /></Field>
        <Field label="What was it for? (optional)"><Input value={note} onChange={setNote} placeholder="Facebook advert for the jackets" /></Field>
        <Field label="When?"><Input type="date" value={on} onChange={setOn} /></Field>
        <button className="btn primary big" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
      </form>
    </Modal>
  )
}

export function MoneyRules() {
  const { settings } = useAuth()
  return <dl className="mr-rules">{moneyRules(settings).map(([, who, why], i) => <div key={i}><dt>{who}</dt><dd>{why}</dd></div>)}</dl>
}

// The whole page, under Payouts and finance: the answer beside the rules.
export function MoneyPage() {
  const [stamp, setStamp] = useState(0); const [cost, setCost] = useState(false)
  return (
    <div className="mr-page">
      <section className="card"><MoneyResult stamp={stamp} onCost={() => setCost(true)} /></section>
      <section className="card"><h3 className="mb">How every payment is worked out</h3><MoneyRules /></section>
      {cost && <CostBox onClose={() => setCost(false)} onSaved={() => { setCost(false); setStamp((v) => v + 1) }} />}
    </div>
  )
}
