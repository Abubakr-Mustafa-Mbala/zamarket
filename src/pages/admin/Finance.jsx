import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { supabase, q } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import Split from './Split'
import Statements from '../../components/Statements'
import ProfitGuard from './ProfitGuard'
import ManagerPay from './ManagerPay'
import { useAuth } from '../../lib/auth'
import { money, date, datetime, n, title } from '../../lib/format'
import { EXPENSE_CATEGORIES } from '../../lib/statuses'
import { Badge, Table, Loading, Modal, Field, Input, Select, useToast, Stat, Tabs } from '../../components/ui'

const TABS = [['owed', 'Who we owe'], ['manager', 'Marketing Manager'], ['requests', 'Payout requests'], ['commissions', 'Commissions'], ['settlements', 'Vendor payouts'], ['statements', 'Statements'], ['expenses', 'Expenses'], ['capital', 'Founder money'], ['split', 'Our split'], ['guard', 'Profit guard']]

export default function Finance() {
  const [sp, setSp] = useSearchParams()
  const tab = sp.get('tab') || 'owed'
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Finance</h1><p>Every kwacha owed, to whom, and why.</p></div></div>
      <Tabs tabs={TABS} value={tab} onChange={(v) => setSp({ tab: v })} />
      {tab === 'owed' && <Owed />}
      {tab === 'requests' && <PayoutRequests />}
      {tab === 'manager' && <ManagerPay />}
      {tab === 'split' && <Split />}
      {tab === 'guard' && <ProfitGuard />}
      {tab === 'commissions' && <Commissions />}
      {tab === 'settlements' && <Settlements />}
      {tab === 'statements' && <section className="card"><h3 className="mb">Payout statements</h3><p className="small muted mb">Every payment we made, numbered. Each was emailed as a PDF to the person paid, with a copy to hello@zamarket.shop.</p><Statements staff /></section>}
      {tab === 'expenses' && <Expenses />}
      {tab === 'capital' && <Capital />}
    </div>
  )
}

function Owed() {
  const { data, loading } = useData(async () => {
    const [comms, setts, purchases] = await Promise.all([
      q(supabase.from('commissions').select('amount,status,eligible_at,reseller:resellers(full_name,phone)').in('status', ['pending', 'verified', 'approved'])),
      q(supabase.from('settlements').select('net_payable,status,vendor:vendors(business_name,payout_info)').in('status', ['pending', 'eligible', 'approved'])),
      q(supabase.from('purchases').select('amount_paid,status,supplier:suppliers(name),items:purchase_items(quantity,unit_price)').neq('status', 'cancelled')),
    ])
    const group = (rows, key, amt, ready) => Object.values(rows.reduce((m, r) => { const k = key(r); m[k] = m[k] || { id: k, name: k, ready: 0, waiting: 0, note: r.note }; if (ready(r)) m[k].ready += amt(r); else m[k].waiting += amt(r); return m }, {}))
    const resellers = group(comms, (c) => c.reseller?.full_name || '?', (c) => n(c.amount), (c) => ['verified', 'approved'].includes(c.status) || new Date(c.eligible_at) < new Date())
    const vendors = group(setts.map((s) => ({ ...s, note: s.vendor?.payout_info })), (s) => s.vendor?.business_name || '?', (s) => n(s.net_payable), (s) => s.status !== 'pending')
    const suppliers = purchases.map((p) => ({ name: p.supplier?.name || '?', owed: p.items.reduce((t, i) => t + i.quantity * n(i.unit_price), 0) - n(p.amount_paid) })).filter((s) => s.owed > 0)
      .reduce((m, s) => { m[s.name] = m[s.name] || { id: s.name, name: s.name, ready: 0, waiting: 0 }; m[s.name].ready += s.owed; return m }, {})
    return { resellers, vendors, suppliers: Object.values(suppliers) }
  }, [])
  if (loading || !data) return <Loading />
  const total = (rows) => rows.reduce((t, r) => t + r.ready, 0)
  const all = (rows) => rows.reduce((t, r) => t + r.ready + r.waiting, 0)
  const sub = (rows, later) => (all(rows) - total(rows) > 0 ? `${money(total(rows))} to pay now · ${money(all(rows) - total(rows))} ${later}` : 'to pay now')
  const Block = ({ title: t, rows, hint }) => (
    <div className="card">
      <div className="card-title"><h3>{t}</h3><span className="strong money copper">{money(all(rows))}</span></div>
      {rows.length === 0 ? <p className="small muted">Nothing owed.</p> : rows.map((r) => (
        <div key={r.id} className="between small" style={{ padding: '4px 0' }}>
          <span>{r.name}{r.note && <span className="tiny muted"> · {r.note}</span>}</span>
          <span className="row"><span className="money strong">{money(r.ready + r.waiting)}</span>{r.waiting > 0 && <span className="tiny muted">{money(r.waiting)} {hint}</span>}</span>
        </div>
      ))}
    </div>
  )
  return (
    <div className="stack">
      <div className="grid-3">
        <Stat label="Owed to affiliates" value={money(all(data.resellers))} sub={sub(data.resellers, 'after the grace period')} />
        <Stat label="Owed to vendors" value={money(all(data.vendors))} sub={sub(data.vendors, 'after the return window')} />
        <Stat label="Owed to suppliers" value={money(total(data.suppliers))} sub="unpaid purchases" />
      </div>
      <Block title="Affiliates" rows={data.resellers} hint="still in the grace period" />
      <Block title="Vendors" rows={data.vendors} hint="still in the return window" />
      <Block title="Suppliers" rows={data.suppliers} />
      <p className="tiny muted">Pay people, then mark items as paid in the Commissions and Vendor payouts tabs so the numbers stay honest.</p>
    </div>
  )
}

function PayoutRequests() {
  const toast = useToast()
  const { data, loading, reload } = useData(() => q(
    supabase.from('payouts').select('*,reseller:resellers(full_name,phone),vendor:vendors(business_name,phone)').order('requested_at', { ascending: false }).limit(200)
  ), [])
  const act = async (p, status) => {
    const note = status === 'rejected' ? window.prompt('Why not?') : null
    if (status === 'rejected' && !note) return
    let ref = null
    if (status === 'paid') {
      ref = window.prompt(`Confirm you have sent ${money(p.amount)}${p.details ? ` to ${p.details}` : ''}. Type the transaction reference from the ${p.method || 'mobile money'} message (it goes on their payout statement):`)
      if (ref == null) return
    }
    const { error } = await supabase.rpc('set_payout_status', { p_payout: p.id, p_status: status, p_note: status === 'paid' ? (ref.trim() || null) : note })
    if (error) return toast(error.message, true)
    toast(status === 'paid' ? 'Paid. Their statement is on its way by email' : `Request ${status}`); reload()
  }
  if (loading) return <Loading />
  const waiting = (data || []).filter((p) => ['requested', 'approved'].includes(p.status))
  const done = (data || []).filter((p) => !['requested', 'approved'].includes(p.status))
  const row = (p) => {
    const who = p.reseller?.full_name || p.vendor?.business_name || '—'
    const phone = p.reseller?.phone || p.vendor?.phone
    return (
      <div key={p.id} className="mini-row">
        <span className="grow">
          <strong>{who}</strong>
          <span className="tiny muted">{p.payee_type === 'reseller' ? 'Affiliate' : 'Vendor'} · {date(p.requested_at)} · {p.method}{p.details ? ` to ${p.details}` : ''}{phone ? ` · ${phone}` : ''}</span>
          {p.note && <span className="tiny muted">{p.note}</span>}
        </span>
        <span className="strong money">{money(p.amount)}</span>
        <Badge status={{ requested: 'pending', approved: 'approved', paid: 'paid', rejected: 'rejected' }[p.status]}>
          {{ requested: 'Waiting', approved: 'Approved', paid: 'Paid', rejected: 'Not approved' }[p.status]}
        </Badge>
        {p.status === 'requested' && <div className="btn-row"><button className="btn sm" onClick={() => act(p, 'approved')}>Approve</button><button className="btn sm ghost" onClick={() => act(p, 'rejected')}>Decline</button></div>}
        {['requested', 'approved'].includes(p.status) && <button className="btn sm buy" onClick={() => act(p, 'paid')}>Mark paid</button>}
      </div>
    )
  }
  return (
    <div className="stack">
      <p className="small muted">Affiliates and vendors ask to be paid here. Send the money the way they asked, then tap Mark paid. That settles the commissions or vendor payouts behind it, so nothing is paid twice, and emails them a numbered payout statement.</p>
      <section className="card">
        <div className="card-title"><h3>Waiting</h3><span className="strong money copper">{money(waiting.reduce((t, p) => t + n(p.amount), 0))}</span></div>
        {waiting.length === 0 ? <p className="small muted">No requests right now.</p> : <div className="mini-table">{waiting.map(row)}</div>}
      </section>
      {done.length > 0 && (
        <section className="card">
          <h3 className="mb">History</h3>
          <div className="mini-table">{done.map(row)}</div>
        </section>
      )}
    </div>
  )
}

// One careful step for anything that moves money or takes it away. Reject and
// restore need a written reason (kept in the audit log); paying needs a
// second look at the amount. Closing the box changes nothing.
function Decide({ ask, onClose, onDone }) {
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)
  const needs = !!ask.reason
  const go = async () => { setBusy(true); const ok = await onDone(reason.trim()); setBusy(false); if (ok) onClose() }
  return (
    <Modal title={ask.title} onClose={onClose}>
      <div className="stack-sm">
        <p>{ask.text}</p>
        {needs && <Field label={ask.reason} hint="Required. It is saved with the record."><textarea className="input" rows={3} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder={ask.placeholder || ''} /></Field>}
        <div className="btn-row">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className={`btn ${ask.danger ? 'danger' : 'primary'}`} disabled={busy || (needs && reason.trim().length < 4)} onClick={go}>{busy ? 'Saving…' : ask.confirm}</button>
        </div>
      </div>
    </Modal>
  )
}

// Paying money: say how it was sent and the transaction reference. ZaMarket
// then writes a numbered payout statement and emails it as a PDF.
const METHODS = ['Airtel Money', 'MTN Mobile Money', 'Zamtel Money', 'Bank transfer', 'Cash']
function Pay({ ask, onClose, onPaid }) {
  const toast = useToast()
  const [method, setMethod] = useState(METHODS[0])
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  // Cash has no reference; for the others it is optional (it goes on the statement when given).
  const cash = method === 'Cash'
  const go = async () => {
    setBusy(true)
    const { data, error } = await supabase.rpc('pay_out', { p_kind: ask.kind, p_ids: ask.ids, p_method: method, p_reference: cash ? null : reference.trim() || null })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast(`Paid. Statement ${data.number}${data.emailed ? ' emailed to them' : ' saved (they have no email on file)'}`)
    onPaid(); onClose()
  }
  return (
    <Modal title="Mark as paid" onClose={onClose}>
      <div className="stack-sm">
        <p>{ask.text}</p>
        <Field label="How did you send it?"><Select value={method} onChange={setMethod}>{METHODS.map((m) => <option key={m}>{m}</option>)}</Select></Field>
        {!cash && <Field label="Transaction reference (optional)" hint="From the confirmation message, if you have it. It goes on their payout statement."><Input value={reference} onChange={setReference} placeholder="e.g. MP241215.1142.A1" /></Field>}
        <p className="tiny muted">Paid items cannot be changed. A numbered statement is emailed to them as a PDF, with a copy to hello@zamarket.shop.</p>
        <div className="btn-row">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Saving…' : ask.confirm}</button>
        </div>
      </div>
    </Modal>
  )
}

const OPEN_C = ['pending', 'verified', 'approved']
const commissionReady = (c) => (!c.order || c.order.status === 'completed') && (!c.eligible_at || new Date(c.eligible_at) <= new Date())

function Commissions() {
  const toast = useToast()
  const [filter, setFilter] = useState('open')
  const [ask, setAsk] = useState(null)
  const [pay, setPay] = useState(null)
  const { data, loading, reload } = useData(() => q(supabase.from('commissions').select('*,reseller:resellers(full_name,phone),order:orders(order_number,status)').order('created_at', { ascending: false }).limit(300)), [])
  const rows = (data || []).filter((c) => (filter === 'open' ? OPEN_C.includes(c.status) : filter === 'paid' ? c.status === 'paid' : ['rejected', 'reversed'].includes(c.status)))
  const move = async (c, status, reason) => {
    const { error } = await supabase.rpc('set_commission_status', { p_id: c.id, p_status: status, p_reason: reason || null })
    if (error) { toast(error.message, true); return false }
    toast({ paid: 'Marked as paid', rejected: 'Commission rejected', pending: 'Commission restored to Open' }[status] || 'Saved'); reload(); return true
  }
  const who = (c) => c.reseller?.full_name || 'the affiliate'
  return (
    <div className="stack">
      <div className="segmented"><button className={filter === 'open' ? 'on' : ''} onClick={() => setFilter('open')}>Open</button><button className={filter === 'paid' ? 'on' : ''} onClick={() => setFilter('paid')}>Paid</button><button className={filter === 'void' ? 'on' : ''} onClick={() => setFilter('void')}>Rejected</button></div>
      <p className="tiny muted">A commission is ready to pay once the order is completed and the wait for refunds has passed. Refunded orders cancel unpaid commissions by themselves.</p>
      {filter === 'open' && <PayAllRow groups={groupReady((data || []).filter((c) => OPEN_C.includes(c.status) && commissionReady(c)), (c) => c.reseller_id, (c) => c.amount)}
        label={(g) => g.items[0].reseller?.full_name || 'Affiliate'}
        onPay={(g) => setPay({ kind: 'commission', ids: g.items.map((c) => c.id), text: `You have sent ${money(g.total)} to ${g.items[0].reseller?.full_name || 'the affiliate'}${g.items[0].reseller?.phone ? ` (${g.items[0].reseller.phone})` : ''} for ${g.items.length} sales: ${g.items.map((c) => `#${c.order?.order_number}`).join(', ')}. They get one statement.`, confirm: `Yes, ${money(g.total)} sent` })} />}
      {loading ? <Loading /> : (
        <Table rows={rows} empty="No commissions in this view" cols={[
          { key: 'reseller', label: 'Affiliate', render: (c) => <div><div className="strong">{who(c)}</div><div className="tiny muted">#{c.order?.order_number} · order {title(c.order?.status)}</div>{c.notes && !OPEN_C.includes(c.status) && <div className="tiny muted">Reason: {c.notes}</div>}</div> },
          { key: 'amount', label: 'Amount', num: true, render: (c) => money(c.amount) },
          { key: 'status', label: 'Status', render: (c) => OPEN_C.includes(c.status) ? <span className={commissionReady(c) ? 'ok strong tiny' : 'muted tiny'}>{commissionReady(c) ? 'Ready to pay' : c.order && c.order.status !== 'completed' ? 'After the order is completed' : `Ready ${datetime(c.eligible_at)}`}</span> : <Badge status={c.status} /> },
          { key: 'x', label: '', render: (c) => (
            <div className="btn-row">
              {OPEN_C.includes(c.status) && <button className="btn sm primary" disabled={!commissionReady(c)} onClick={() => setPay({ kind: 'commission', ids: [c.id], text: `You have sent ${money(c.amount)} to ${who(c)}${c.reseller?.phone ? ` (${c.reseller.phone})` : ''} for order #${c.order?.order_number}.`, confirm: `Yes, ${money(c.amount)} is paid` })}>Mark paid</button>}
              {OPEN_C.includes(c.status) && <button className="btn sm ghost" onClick={() => setAsk({ c, status: 'rejected', danger: true, title: 'Reject this commission?', text: `${who(c)} will not be paid ${money(c.amount)} for order #${c.order?.order_number}. You can restore it later from Rejected.`, reason: 'Why is it rejected?', placeholder: 'e.g. Test order, or the customer was the affiliate themselves', confirm: 'Reject' })}>Reject</button>}
              {c.status === 'rejected' && <button className="btn sm" onClick={() => setAsk({ c, status: 'pending', title: 'Restore this commission?', text: `${money(c.amount)} for ${who(c)} goes back to Open and follows the normal steps again.`, reason: 'Why is it restored?', placeholder: 'e.g. Rejected by mistake', confirm: 'Restore' })}>Restore</button>}
            </div>
          ) },
        ]} />
      )}
      {ask && <Decide ask={ask} onClose={() => setAsk(null)} onDone={(r) => move(ask.c, ask.status, r)} />}
      {pay && <Pay ask={pay} onClose={() => setPay(null)} onPaid={reload} />}
    </div>
  )
}

// Pay all: everything ready for one person, paid at once with one statement.
// Only people with two or more ready items are listed; one item is paid from its row.
function groupReady(items, key, amount) {
  const by = new Map()
  for (const it of items) { const k = key(it); if (!k) continue; const g = by.get(k) || { key: k, items: [], total: 0 }; g.items.push(it); g.total += Number(amount(it)) || 0; by.set(k, g) }
  return [...by.values()].filter((g) => g.items.length > 1).sort((a, b) => b.total - a.total)
}
function PayAllRow({ groups, label, onPay }) {
  if (!groups.length) return null
  return (
    <section className="card stack-sm">
      <h3>Pay all at once</h3>
      <div className="mini-table">{groups.map((g) => (
        <div key={g.key} className="mini-row"><span className="grow"><strong>{label(g)}</strong><span className="tiny muted">{g.items.length} ready</span></span><span className="strong money">{money(g.total)}</span><button type="button" className="btn sm primary" onClick={() => onPay(g)}>Pay all</button></div>
      ))}</div>
    </section>
  )
}

const OPEN_S = ['pending', 'eligible', 'approved']
// Order-ahead and we-buy-it-for-you lines are paid as soon as the buyer pays
// (marked early); every other sale after the order is completed.
const payoutReady = (s) => s.early || s.order?.status === 'completed'

function Settlements() {
  const toast = useToast()
  const [filter, setFilter] = useState('open')
  const [pay, setPay] = useState(null)
  const { data, loading, reload } = useData(() => q(supabase.from('settlements').select('*,vendor:vendors(business_name,payout_info),order:orders(order_number,status)').order('created_at', { ascending: false }).limit(300)), [])
  const rows = (data || []).filter((s) => (filter === 'open' ? OPEN_S.includes(s.status) : filter === 'paid' ? s.status === 'paid' : s.status === 'cancelled'))
  return (
    <div className="stack">
      <div className="segmented"><button className={filter === 'open' ? 'on' : ''} onClick={() => setFilter('open')}>Open</button><button className={filter === 'paid' ? 'on' : ''} onClick={() => setFilter('paid')}>Paid</button><button className={filter === 'void' ? 'on' : ''} onClick={() => setFilter('void')}>Cancelled</button></div>
      <p className="tiny muted">The vendor gets the sale minus our fee. It is ready to pay as soon as the order is completed; order-ahead and we-buy-it-for-you lines are ready as soon as the buyer pays. Cancelled or refunded orders cancel the payout by themselves.</p>
      {filter === 'open' && <PayAllRow groups={groupReady((data || []).filter((x) => OPEN_S.includes(x.status) && payoutReady(x)), (x) => x.vendor_id, (x) => x.net_payable)}
        label={(g) => g.items[0].vendor?.business_name || 'Seller'}
        onPay={(g) => setPay({ kind: 'settlement', ids: g.items.map((x) => x.id), text: `You have sent ${money(g.total)} to ${g.items[0].vendor?.business_name || 'the seller'}${g.items[0].vendor?.payout_info ? ` (${g.items[0].vendor.payout_info})` : ''} for ${g.items.length} sales: ${g.items.map((x) => `#${x.order?.order_number}`).join(', ')}. They get one statement.`, confirm: `Yes, ${money(g.total)} sent` })} />}
      {loading ? <Loading /> : (
        <Table rows={rows} empty="No payouts in this view" cols={[
          { key: 'vendor', label: 'Vendor', render: (s) => <div><div className="strong">{s.vendor?.business_name}</div><div className="tiny muted">#{s.order?.order_number}{s.vendor?.payout_info ? ` · ${s.vendor.payout_info}` : ''}</div></div> },
          { key: 'gross', label: 'Sale', num: true, render: (s) => money(s.gross) },
          { key: 'marketplace_fee', label: 'Our fee', num: true, render: (s) => money(s.marketplace_fee) },
          { key: 'net_payable', label: 'Pay vendor', num: true, render: (s) => <span className="strong">{money(s.net_payable)}</span> },
          { key: 'status', label: 'Status', render: (s) => OPEN_S.includes(s.status) ? <span className={payoutReady(s) ? 'ok strong tiny' : 'muted tiny'}>{payoutReady(s) ? (s.early ? 'Ready to pay (paid ahead)' : 'Ready to pay') : `After the order is completed (now ${title(s.order?.status)})`}</span> : <Badge status={s.status} /> },
          { key: 'x', label: '', render: (s) => OPEN_S.includes(s.status) && (
            <button className="btn sm primary" disabled={!payoutReady(s)} onClick={() => setPay({ kind: 'settlement', ids: [s.id], text: `You have sent ${money(s.net_payable)} to ${s.vendor?.business_name}${s.vendor?.payout_info ? ` (${s.vendor.payout_info})` : ''} for order #${s.order?.order_number}.`, confirm: `Yes, ${money(s.net_payable)} is paid` })}>Mark paid</button>
          ) },
        ]} />
      )}
      {pay && <Pay ask={pay} onClose={() => setPay(null)} onPaid={reload} />}
    </div>
  )
}

function Expenses() {
  const toast = useToast()
  const { user } = useAuth()
  const [add, setAdd] = useState(false)
  const [f, setF] = useState({ category: 'packaging', amount: '', description: '', spent_on: new Date().toISOString().slice(0, 10) })
  const { data, loading, reload } = useData(() => q(supabase.from('expenses').select('*').order('spent_on', { ascending: false }).limit(300)), [])
  const submit = async (e) => {
    e.preventDefault()
    const { error } = await supabase.from('expenses').insert({ category: f.category, amount: n(f.amount), description: f.description || null, spent_on: f.spent_on, created_by: user.id })
    if (error) return toast(error.message, true)
    toast('Expense saved'); setAdd(false); setF({ ...f, amount: '', description: '' }); reload()
  }
  const total = (data || []).reduce((t, e) => t + n(e.amount), 0)
  return (
    <div className="stack">
      <div className="between"><span className="muted">Total logged: <span className="strong money">{money(total)}</span></span><button className="btn primary" onClick={() => setAdd(true)}>Add expense</button></div>
      {loading ? <Loading /> : (
        <Table rows={data} empty="No expenses logged" cols={[
          { key: 'spent_on', label: 'Date', render: (e) => date(e.spent_on) },
          { key: 'category', label: 'Category', render: (e) => title(e.category) },
          { key: 'description', label: 'What' },
          { key: 'amount', label: 'Amount', num: true, render: (e) => money(e.amount) },
        ]} />
      )}
      {add && (
        <Modal title="Add expense" onClose={() => setAdd(false)}>
          <form onSubmit={submit} className="form-grid">
            <Field label="Category"><Select value={f.category} onChange={(v) => setF({ ...f, category: v })} options={EXPENSE_CATEGORIES} /></Field>
            <Field label="Date"><Input type="date" value={f.spent_on} onChange={(v) => setF({ ...f, spent_on: v })} /></Field>
            <Field label="Amount"><Input money value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required /></Field>
            <Field label="What for"><Input value={f.description} onChange={(v) => setF({ ...f, description: v })} /></Field>
            <div className="span"><button className="btn primary block">Save</button></div>
          </form>
        </Modal>
      )}
    </div>
  )
}

function Capital() {
  const toast = useToast()
  const { user, isFounder, settings } = useAuth()
  const [add, setAdd] = useState(null)
  const [f, setF] = useState({ amount: '', purpose: '' })
  const { data, loading, reload } = useData(async () => ({
    ins: await q(supabase.from('founder_contributions').select('*,founder:profiles(full_name)').order('contributed_on', { ascending: false })),
    outs: await q(supabase.from('founder_withdrawals').select('*,founder:profiles(full_name)').order('withdrawn_on', { ascending: false })),
  }), [])
  if (!isFounder) return <p className="muted">Only founders can see founder money.</p>
  if (loading || !data) return <Loading />
  const totalIn = data.ins.reduce((t, x) => t + n(x.amount), 0)
  const totalOut = data.outs.reduce((t, x) => t + n(x.amount), 0)
  const submit = async (e) => {
    e.preventDefault()
    const table = add === 'in' ? 'founder_contributions' : 'founder_withdrawals'
    const { error } = await supabase.from(table).insert({ founder_id: user.id, amount: n(f.amount), purpose: f.purpose || null })
    if (error) return toast(error.message, true)
    toast('Saved'); setAdd(null); setF({ amount: '', purpose: '' }); reload()
  }
  const alloc = settings.capital_allocation || {}
  return (
    <div className="stack">
      <div className="grid-3">
        <Stat label="Founders put in" value={money(totalIn)} />
        <Stat label="Founders took out" value={money(totalOut)} />
        <Stat label="Net capital in the business" value={money(totalIn - totalOut)} />
      </div>
      <p className="tiny muted">Founder money is not revenue. It is tracked separately so profit numbers stay honest.</p>
      {Object.keys(alloc).length > 0 && (
        <div className="card"><h3 className="mb">Starting capital plan</h3><div className="row">{Object.entries(alloc).map(([k, v]) => <span key={k} className="badge">{title(k)}: {v}</span>)}</div><p className="tiny muted mt">Edit in Settings.</p></div>
      )}
      <div className="btn-row"><button className="btn primary" onClick={() => setAdd('in')}>Record contribution</button><button className="btn" onClick={() => setAdd('out')}>Record withdrawal</button></div>
      <div className="grid-2 tight">
        <div className="card"><h3 className="mb">Contributions</h3><Table rows={data.ins} empty="None yet" cols={[{ key: 'contributed_on', label: 'Date', render: (x) => date(x.contributed_on) }, { key: 'founder', label: 'Who', render: (x) => x.founder?.full_name }, { key: 'purpose', label: 'Purpose' }, { key: 'amount', label: 'Amount', num: true, render: (x) => money(x.amount) }]} /></div>
        <div className="card"><h3 className="mb">Withdrawals</h3><Table rows={data.outs} empty="None yet" cols={[{ key: 'withdrawn_on', label: 'Date', render: (x) => date(x.withdrawn_on) }, { key: 'founder', label: 'Who', render: (x) => x.founder?.full_name }, { key: 'purpose', label: 'Purpose' }, { key: 'amount', label: 'Amount', num: true, render: (x) => money(x.amount) }]} /></div>
      </div>
      {add && (
        <Modal title={add === 'in' ? 'Founder contribution' : 'Founder withdrawal'} onClose={() => setAdd(null)}>
          <form onSubmit={submit} className="stack">
            <Field label="Amount"><Input money value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required /></Field>
            <Field label="Purpose"><Input value={f.purpose} onChange={(v) => setF({ ...f, purpose: v })} /></Field>
            <button className="btn primary block">Save</button>
          </form>
        </Modal>
      )}
    </div>
  )
}
