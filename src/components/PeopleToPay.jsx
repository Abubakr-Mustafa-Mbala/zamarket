import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, q } from '../lib/supabase'
import { useData } from '../lib/useData'
import { money, n } from '../lib/format'
import { BONUS_WHY } from '../lib/moneyRules'
import { Loading } from './ui'
import PayBox from '../pages/admin/PayBox'

// Everyone ZaMarket owes, one line a person, with what it is for. What can be
// sent now has a Pay button (one tap, one statement); what comes later says
// when. Nothing that has to be paid is left out of this list.
const day = (d) => new Date(String(d).length === 10 ? `${d}T12:00:00` : d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
const monthName = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00`).toLocaleDateString('en-GB', { month: 'long' })
const OPEN_C = ['pending', 'verified', 'approved']
const OPEN_S = ['pending', 'eligible', 'approved']
const commissionReady = (c) => (!c.order || c.order.status === 'completed') && (!c.eligible_at || new Date(c.eligible_at) <= new Date())
const settlementReady = (s) => s.early || s.order?.status === 'completed'
const iso = (offset) => { const t = new Date(); return new Date(Date.UTC(t.getFullYear(), t.getMonth() + offset, 1)).toISOString().slice(0, 10) }

export async function loadPeople() {
  const [comms, setts, bonuses, friends, data, last, now] = await Promise.all([
    q(supabase.from('commissions').select('id,amount,status,eligible_at,reseller_id,reseller:resellers(full_name,phone,is_test),order:orders(order_number,status)').in('status', OPEN_C)),
    q(supabase.from('settlements').select('id,net_payable,status,early,vendor_id,vendor:vendors(business_name,payout_info,phone),order:orders(order_number,status)').in('status', OPEN_S)),
    q(supabase.from('bonus_credits').select('id,kind,amount,payee_type,reseller_id,vendor_id,reseller:resellers(full_name,phone,is_test),vendor:vendors(business_name,payout_info,phone),order:orders(order_number)').eq('status', 'eligible')),
    q(supabase.from('referrals').select('id,referrer_name,referrer_phone,reward,order:orders(order_number)').eq('status', 'eligible')).catch(() => []),
    supabase.rpc('manager_allowance_due').then((r) => r.data || []),
    supabase.rpc('manager_payroll', { p_month: iso(-1) }).then((r) => r.data?.managers || []),
    supabase.rpc('manager_payroll', { p_month: iso(0) }).then((r) => r.data?.managers || []),
  ])
  const by = new Map()
  const at = (key, role, name, to, kind) => { if (!by.has(key)) by.set(key, { id: key, role, name, to, kind, now: 0, later: [], why: [], ids: [], bonusIds: [] }); return by.get(key) }
  const order = (x) => (x.order?.order_number ? ` on #${x.order.order_number}` : '')
  for (const s of setts) {
    const x = at(`v${s.vendor_id}`, 'Seller', s.vendor?.business_name || 'Seller', s.vendor?.payout_info || s.vendor?.phone, 'settlement')
    if (settlementReady(s)) { x.now += n(s.net_payable); x.ids.push(s.id); x.why.push([`Their price${order(s)}`, n(s.net_payable)]) } else x.later.push([`Their price${order(s)}`, n(s.net_payable), 'after delivery'])
  }
  for (const c of comms) {
    const x = at(`r${c.reseller_id}`, 'Affiliate', c.reseller?.full_name || 'Giveaway referrer', c.reseller?.phone, 'commission')
    if (commissionReady(c)) { x.now += n(c.amount); x.ids.push(c.id); x.why.push([`Commission${order(c)}`, n(c.amount)]) } else x.later.push([`Commission${order(c)}`, n(c.amount), c.order?.status === 'completed' && c.eligible_at ? `from ${day(c.eligible_at)}` : 'after delivery'])
  }
  for (const b of bonuses) {
    if (b.reseller?.is_test) continue // the owner's own test account is never owed money
    const x = b.payee_type === 'vendor' ? at(`v${b.vendor_id}`, 'Seller', b.vendor?.business_name || 'Seller', b.vendor?.payout_info || b.vendor?.phone, 'settlement') : at(`r${b.reseller_id}`, 'Affiliate', b.reseller?.full_name || 'Affiliate', b.reseller?.phone, 'commission')
    x.now += n(b.amount); x.bonusIds.push(b.id); x.why.push([`${BONUS_WHY[b.kind] || 'Bonus'}${order(b)}`, n(b.amount)])
  }
  for (const f of friends) { const x = at(`f${f.id}`, 'Customer', f.referrer_name || 'Customer', f.referrer_phone, ''); x.now += n(f.reward); x.link = '/admin/marketing/referrals'; x.why.push([`Brought a friend${order(f)}`, n(f.reward)]) }
  for (const m of now) {
    const x = at(`m${m.user_id}`, 'Manager', m.name, m.phone, ''); x.link = '/admin/finance?tab=manager'
    const d = data.find((y) => y.user_id === m.user_id)
    for (const y of d?.due || []) { x.now += n(d.amount); x.why.push([`Data for ${monthName(y.month)}${y.week ? `, week ${y.week}` : ''}`, n(d.amount)]) }
    if (n(m.shares_ready) > 0) { x.now += n(m.shares_ready); x.why.push(['Share of sales', n(m.shares_ready)]) }
    if (n(m.shares_waiting) > 0) x.later.push(['Share of sales', n(m.shares_waiting), 'a day after delivery'])
    const old = last.find((y) => y.user_id === m.user_id); const t = new Date()
    if (old && n(old.salary_due) > 0 && !old.salary_paid) { const line = [`Salary for ${monthName(iso(-1))}`, n(old.salary_due)]; if (t.getDate() >= 5) { x.now += line[1]; x.why.push(line) } else x.later.push([...line, `on 5 ${monthName(iso(0))}`]) }
    if (m.status === 'active' && n(m.salary_due) > 0 && !m.salary_paid) x.later.push([`Salary for ${monthName(iso(0))}`, n(m.salary_due), `on 5 ${monthName(iso(1))}`])
    if (d?.next && !(d.due || []).length) x.later.push(['Data', n(d.amount), `on ${day(d.next)}`])
  }
  return [...by.values()].map((x) => ({ ...x, now: Math.round(x.now * 100) / 100 })).sort((a, b) => b.now - a.now)
}

export default function PeopleToPay({ people, onPaid }) {
  const [pay, setPay] = useState(null)
  const own = useData(() => (people ? Promise.resolve(people) : loadPeople()), [people])
  const list = people || own.data
  if (own.error) return <div role="alert"><p className="small">The list did not load.</p><button type="button" className="btn sm" onClick={own.reload}>Try again</button></div>
  if (!list) return <Loading />
  const ready = list.filter((x) => x.now > 0); const later = list.filter((x) => x.later.length)
  const sum = ready.reduce((t, x) => t + x.now, 0)
  return (
    <div className="pp">
      <div className="pp-top"><span>To pay now</span><b>{money(sum)}</b></div>
      {!ready.length && <p className="small muted">Nobody is waiting for money today.</p>}
      {ready.map((x) => (
        <div key={x.id} className="pp-row">
          <div><b>{x.name}</b><small>{x.role}</small>{x.why.map(([w, a], i) => <span key={i}>{w}: {money(a)}</span>)}</div>
          <div className="pp-do"><b>{money(x.now)}</b>
            {x.link ? <Link className="btn sm primary" to={x.link}>Pay</Link>
              : <button type="button" className="btn sm primary" onClick={() => setPay({ kind: x.kind, ids: x.ids, bonusIds: x.bonusIds, text: `You have sent ${money(x.now)} to ${x.name}${x.to ? ` (${x.to})` : ''}. It is for: ${x.why.map(([w, a]) => `${w} ${money(a)}`).join(', ')}.`, confirm: `Yes, ${money(x.now)} is sent` })}>Pay</button>}
          </div>
        </div>
      ))}
      {later.length > 0 && (
        <details className="pp-later"><summary>Coming later: {money(later.reduce((t, x) => t + x.later.reduce((u, y) => u + y[1], 0), 0))}</summary>
          {later.map((x) => x.later.map(([w, a, when], i) => <div key={`${x.id}${i}`} className="pp-line"><span>{x.name}. {w}, {when}</span><b>{money(a)}</b></div>))}
        </details>
      )}
      {pay && <PayBox ask={pay} onClose={() => setPay(null)} onPaid={() => { own.reload(); onPaid?.() }} />}
    </div>
  )
}
