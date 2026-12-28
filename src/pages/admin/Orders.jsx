import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase, q } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money, datetime, title, n } from '../../lib/format'
import { ORDER_NEXT, SOURCES, CHANNELS, PAYMENT_METHODS } from '../../lib/statuses'
import { moveOrderTo } from '../../lib/orderMove'
import { Badge, Table, Loading, Modal, Field, Input, Select, Textarea, useToast, Breakdown, Tabs, CopyLine } from '../../components/ui'
import { useLocations } from '../public/Checkout'
import { niceDate } from '../../lib/madeToOrder'
import Icon from '../../lib/icons'
import { useWhoSent, whoSentNote } from '../../lib/whoSent'
import SaleMoney from '../../components/SaleMoney'

const FILTERS = [['', 'All'], ['pending', 'New'], ['active', 'In progress'], ['completed', 'Completed'], ['problem', 'Problems']]
const ACTIVE = ['confirmed', 'payment_pending', 'paid', 'processing', 'ready_for_dispatch', 'out_for_delivery', 'delivered']
const PROBLEM = ['cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review', 'customer_unreachable']

export function OrdersList() {
  const [sp, setSp] = useSearchParams()
  const nav = useNavigate()
  const filter = sp.get('status') || ''
  const [manual, setManual] = useState(sp.get('new') === '1')
  const { data, loading, reload } = useData(async () => {
    let qry = supabase.from('orders').select('*,customer:customers(full_name,phone),district:districts(name),reseller:resellers(code,full_name)').order('created_at', { ascending: false }).limit(200)
    if (filter === 'pending') qry = qry.eq('status', 'pending')
    else if (filter === 'active') qry = qry.in('status', ACTIVE)
    else if (filter === 'completed') qry = qry.eq('status', 'completed')
    else if (filter === 'problem') qry = qry.in('status', PROBLEM)
    return q(qry)
  }, [filter])

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Orders</h1><p>Every sale, wherever it happened. Choose a status below to focus on the orders that need attention.</p></div>
        <button className="btn primary" onClick={() => setManual(true)}><Icon.cart /> Record a sale</button>
      </div>
      <div className="order-workflow-hint"><Icon.info /><span><strong>Simple workflow:</strong> New order → Confirm customer → Record payment → Dispatch → Complete. Open an order to see its next action.</span></div>
      <Tabs tabs={FILTERS} value={filter} onChange={(v) => setSp(v ? { status: v } : {})} />
      {loading ? <Loading /> : (
        <Table
          rows={data}
          onRow={(r) => nav(`/admin/orders/${r.id}`)}
          empty="No orders in this view"
          cols={[
            { key: 'order_number', label: '#', render: (r) => <span className="strong">#{r.order_number}</span> },
            { key: 'customer', label: 'Customer', render: (r) => <div><div>{r.customer?.full_name}</div><div className="tiny muted">{r.customer?.phone}</div></div> },
            { key: 'needed_by', label: 'Needed', render: (r) => r.needed_by ? <span className="strong copper">{niceDate(r.needed_by)}</span> : <span className="muted">—</span> },
            { key: 'where', label: 'Where', render: (r) => <span>{r.district?.name || '—'}{!r.is_local && r.district && <span className="badge warn" style={{ marginLeft: 6 }}>Outside zone</span>}</span> },
            { key: 'status', label: 'Status', render: (r) => <span className="row"><Badge status={r.status} />{r.risk_flags?.length > 0 && <span className="badge bad" title={r.risk_flags.join(', ')}>!</span>}</span> },
            { key: 'payment_status', label: 'Payment', render: (r) => <Badge status={r.payment_status === 'paid' ? 'paid' : 'pending'}>{title(r.payment_status)}</Badge> },
            { key: 'seller', label: 'Brought by', render: (r) => r.reseller ? r.reseller.full_name : 'ZaMarket' },
            { key: 'total', label: 'Total', num: true, render: (r) => money(r.total) },
            { key: 'created_at', label: 'Placed', render: (r) => <span className="tiny muted">{datetime(r.created_at)}</span> },
          ]}
        />
      )}
      {manual && <ManualSale onClose={() => setManual(false)} onDone={(id) => { setManual(false); if (id) nav(`/admin/orders/${id}`); else reload() }} />}
    </div>
  )
}

export function OrderDetail() {
  const { id } = useParams()
  const { advanced, settings, isFounder } = useAuth()
  const toast = useToast()
  const [pay, setPay] = useState(false)
  const [review, setReview] = useState(false)
  const [fee, setFee] = useState(null)
  const [reason, setReason] = useState('')
  const { data: o, loading, reload } = useData(() => q(
    supabase.from('orders').select('*,customer:customers(*),province:provinces(name),district:districts(name),reseller:resellers(code,full_name,phone),items:order_items(*,product:products(name,owner_type,fulfilment),vendor:vendors(business_name),offer:offers(name)),agreements:sale_agreements(ref,view_key,kind,order_item_id),payments(*),delivery:deliveries(*),commissions(*),settlements(*,vendor:vendors(business_name))').eq('id', id).single()
  ), [id])
  const { data: log } = useData(() => advanced ? q(supabase.from('audit_logs').select('*').eq('entity_id', id).order('created_at')) : Promise.resolve([]), [id, advanced])

  // Who gets what from this sale, down to the last ngwee. Only the founder sees it.
  const { data: split, reload: reloadSplit } = useData(async () => (isFounder ? (await supabase.rpc('sale_money', { p_order: id })).data?.sales?.[0] || null : null), [id, isFounder, o?.status, o?.payment_status, o?.total])

  if (loading || !o) return <Loading />
  const next = ORDER_NEXT[o.status] || []
  const move = async (status) => {
    const needsReason = ['cancelled', 'refunded', 'returned', 'failed_delivery', 'fraud_review'].includes(status)
    const r = needsReason ? (reason || window.prompt(`Reason for marking as ${title(status).toLowerCase()}?`)) : reason || null
    if (needsReason && !r) return
    const { error } = await moveOrderTo(supabase, id, status, r)
    if (error) { reload(); return toast(error.message, true) }
    toast(`Order marked ${title(status).toLowerCase()}`)
    setReason('')
    reload()
  }
  const markCollected = async (item) => {
    const { error } = await supabase.rpc('vendor_set_item_status', { p_item: item, p_status: 'collected' })
    if (error) return toast(error.message, true)
    toast('Marked collected from vendor'); reload()
  }
  const saveFee = async () => {
    const f = n(fee)
    const { error } = await supabase.from('orders').update({ delivery_fee: f, delivery_fee_status: 'confirmed', total: n(o.subtotal) + f }).eq('id', id)
    if (error) return toast(error.message, true)
    await supabase.from('deliveries').update({ status: 'fee_confirmed' }).eq('order_id', id)
    toast('Delivery fee confirmed'); setFee(null); reload()
  }
  const cost = o.items.reduce((s, i) => s + (i.product?.owner_type === 'founder' ? n(i.unit_cost_snapshot) * i.quantity : 0), 0)
  const comm = o.commissions.filter((c) => !['rejected', 'reversed'].includes(c.status)).reduce((s, c) => s + n(c.amount), 0)
  const fees = o.settlements.filter((s) => s.status !== 'cancelled').reduce((s, x) => s + n(x.marketplace_fee), 0)
  const vendorPay = o.settlements.filter((s) => s.status !== 'cancelled').reduce((s, x) => s + n(x.net_payable), 0)
  const realTrip = n(o.delivery?.delivery_cost) + n(o.delivery?.fuel_cost)
  // Same rule as the books: a real cost if recorded, nothing if the customer
  // collected, otherwise the assumed trip cost from Setup.
  const guessedTrip = !!o.delivery && !realTrip && !o.collection
  const delivCost = realTrip || (guessedTrip ? n(settings.assumed_delivery_cost ?? 25) : 0)
  const setNoTrip = async (on) => {
    const { error } = await supabase.rpc('set_no_trip', { p_order: id, p_no_trip: on, p_reason: on ? 'Customer collected, no trip' : null })
    if (error) return toast(/set_no_trip/.test(error.message) ? 'Run the latest SQL update (37) in Supabase first.' : error.message, true)
    toast(on ? 'Marked: no trip, cost nothing' : 'Marked as delivered by trip'); reload()
  }

  // Settlements are only written when an order completes, so until then the
  // page could say nothing about who was owed what — the first thing anybody
  // wants to know when an order arrives. This works the split out of the
  // order's own lines instead.
  const projected = (() => {
    const bySeller = new Map()
    for (const i of o.items) {
      if (!i.vendor_id) continue
      const cur = bySeller.get(i.vendor_id) || { name: i.vendor?.business_name || 'Seller', gross: 0, theirs: 0 }
      cur.gross += n(i.line_total)
      cur.theirs += n(i.vendor_take) * n(i.quantity)
      bySeller.set(i.vendor_id, cur)
    }
    const rows = [...bySeller.values()]
    const gross = rows.reduce((t, r) => t + r.gross, 0)
    const theirs = rows.reduce((t, r) => t + r.theirs, 0)
    return { rows, gross, theirs, ours: Math.max(0, gross - theirs - comm) }
  })()
  const profit = n(o.subtotal) - cost - vendorPay - comm + n(o.delivery_fee) - delivCost

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <div className="row"><h1>Order #{o.order_number}</h1><Badge status={o.status} /><Badge status={o.payment_status === 'paid' ? 'paid' : 'pending'}>{title(o.payment_status)}</Badge></div>
          <p>{datetime(o.created_at)} · {title(o.channel)} · {o.is_manual ? 'Recorded manually' : 'Online checkout'}</p>
          {o.needed_by && <p className="strong copper">Needed by {niceDate(o.needed_by)}</p>}
        </div>
        <div className="btn-row">
          <Link to={`/admin/orders/${id}/receipt`} className="btn">Print receipt</Link>
          <Link to="/admin/orders" className="btn ghost">All orders</Link>
        </div>
      </div>

      {split && <div className="card"><h3 className="mb">Who gets what</h3><SaleMoney sale={split} onChange={() => { reloadSplit(); reload() }} /></div>}

      <div className="grid-2 tight">
        <div className="card stack-sm">
          <h3>Customer</h3>
          <div className="strong">{o.customer?.full_name}</div>
          <div><a href={`tel:${o.customer?.phone}`}>{o.customer?.phone}</a> · <a href={`https://wa.me/${String(o.customer?.phone || '').replace(/\D/g, '').replace(/^0/, '260')}`} target="_blank" rel="noreferrer">WhatsApp</a></div>
          <div className="small">{[o.address, o.area, o.district?.name, o.province?.name].filter(Boolean).join(', ')}</div>
          {o.instructions && <div className="small muted">Note: {o.instructions}</div>}
          {!o.is_local && <span className="badge warn">Outside Lusaka District — confirm delivery by phone</span>}
          {o.risk_flags?.includes('self_purchase') && <span className="badge bad">Possible self-purchase: the customer's phone matches the affiliate. No commission will be paid.</span>}
          {o.risk_flags?.includes('not_enough_stock') && <span className="badge warn">Ordered more than was in stock. Check stock before confirming.</span>}
        </div>
        <div className="card stack-sm">
          <h3>How it came in</h3>
          <Breakdown items={[['Brought by', o.reseller ? `${o.reseller.full_name} (affiliate)` : 'ZaMarket, no affiliate'], ['Ordered on', title(o.channel)], ['Sold by', [...new Set(o.items.map((i) => i.vendor?.business_name || 'ZaMarket'))].join(', ')]]} />
        </div>
      </div>

      <div className="card">
        <h3 className="mb">Items</h3>
        {o.items.map((i) => (
          <div key={i.id} className="stack-sm" style={{ padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
            <div className="between small">
              <span>{i.quantity} × {i.product?.name}{i.sold_as === 'salam' && <strong> · Order ahead: take the FULL price before ordering from the supplier{i.deliver_by ? `. Deliver by ${new Date(i.deliver_by).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : '. The delivery date is fixed when payment is marked paid'}</strong>}{i.sold_as === 'wakala' && <strong> · Bought for the customer: {money(Number(i.line_total) - Number(i.wakala_fee || 0))} item money held in trust, {money(i.wakala_fee)} service fee. Send them the supplier's receipt; refund any difference</strong>}{i.offer && <span className="offer-tag" style={{ marginLeft: 6, display: 'inline-block', verticalAlign: 'middle' }}>{i.offer.name}</span>}{advanced && i.product?.owner_type === 'founder' && <span className="muted"> · cost {money(i.unit_cost_snapshot)}/unit</span>}</span>
              <span className="money">{money(i.line_total)}</span>
            </div>
            {(o.agreements || []).filter((g) => g.order_item_id === i.id).map((g) => (
              <a key={g.ref} className="tiny" href={`/agreement/${g.ref}?k=${g.view_key}`} target="_blank" rel="noreferrer">Written agreement {g.ref} (sent to the customer by email) ›</a>
            ))}
            {(i.sold_as === 'salam' || i.sold_as === 'wakala') && !(o.agreements || []).some((g) => g.order_item_id === i.id) && <span className="tiny muted">The written agreement is made and emailed when payment is marked paid.</span>}
            {i.choices && Object.keys(i.choices).length > 0 && <div className="tiny">{Object.entries(i.choices).map(([k, v]) => `${k}: ${v}`).join(' · ')}</div>}
            {i.note && <div className="tiny">Message: <span className="strong">“{i.note}”</span></div>}
            {i.vendor_id && !['completed', 'cancelled', 'refunded', 'returned'].includes(o.status) && (
              <div className="between tiny">
                <span className="muted">Vendor: <Badge tone={{ new: 'warn', preparing: 'info', ready: 'ok', collected: 'ok' }[i.vendor_status]}>{{ new: 'Not started', preparing: 'Preparing', ready: 'Ready for collection', collected: 'Collected' }[i.vendor_status]}</Badge></span>
                {i.vendor_status === 'ready' && <button className="btn sm" onClick={() => markCollected(i.id)}>Mark collected</button>}
              </div>
            )}
          </div>
        ))}
        <div className="between small mt"><span>Subtotal</span><span className="money">{money(o.subtotal)}</span></div>
        <div className="between small">
          <span>Delivery fee {o.delivery_fee_status !== 'confirmed' && <span className="badge warn">Not confirmed</span>}</span>
          {fee === null ? (
            <span className="row"><span className="money">{money(o.delivery_fee)}</span>{!['completed', 'cancelled', 'refunded'].includes(o.status) && <button className="btn sm ghost" onClick={() => setFee(o.delivery_fee)}>Change</button>}</span>
          ) : (
            <span className="row"><Input money value={fee} onChange={setFee} style={{ width: 110 }} /><button className="btn sm primary" onClick={saveFee}>Save</button><button className="btn sm ghost" onClick={() => setFee(null)}>Cancel</button></span>
          )}
        </div>
        <div className="between strong mt"><span>Total</span><span className="money">{money(o.total)}</span></div>
      </div>

      <NextStep o={o} next={next} advanced={advanced} onMove={move} onPay={() => setPay(true)} onReview={() => setReview(true)} reason={reason} setReason={setReason} settings={settings} />

      <div className="grid-2 tight">
        <div className="card">
          <h3 className="mb">{split ? 'Delivery trip' : 'Money on this order'}</h3>
          {!split && <Breakdown
            items={[
              ['Customer paid for goods', n(o.subtotal)],
              ['Delivery fee charged', n(o.delivery_fee)],
              cost ? ['Our product cost', -cost, 'bad'] : null,
              vendorPay ? ['Owed to vendor', -vendorPay, 'bad'] : null,
              comm ? ['Affiliate commission', -comm, 'bad'] : null,
              delivCost ? [guessedTrip ? 'Delivery (assumed, no cost recorded)' : 'Delivery & fuel cost', -delivCost, 'bad'] : null,
            ]}
            total={[o.status === 'completed' ? 'Profit' : 'Projected profit', profit, profit >= 0 ? 'ok' : 'bad']}
          />}
          {split && realTrip > 0 && <p className="small">This trip cost {money(realTrip)}, paid from the delivery fund.</p>}
          {fees > 0 && !split && <p className="tiny muted mt">Includes {money(fees)} marketplace fee kept from vendor sales.</p>}
          {!realTrip && o.status !== 'cancelled' && (o.collection
            ? <p className="small mt">No trip: the customer collected it, so delivery cost nothing. <button className="btn sm ghost" onClick={() => setNoTrip(false)}>Undo</button></p>
            : o.delivery && <div className="mt stack-sm"><p className="small muted">{split ? `No trip cost is recorded, so ${money(settings.assumed_delivery_cost ?? 25)} is taken from the delivery fund.` : `No delivery cost recorded, so ${money(settings.assumed_delivery_cost ?? 25)} is assumed.`} Did it cost nothing?</p><button className="btn sm" onClick={() => setNoTrip(true)}>Customer collected, no trip</button></div>)}
        </div>
        <div className="card stack-sm">
          <h3>Payments</h3>
          {o.payments.length === 0 ? <p className="muted small">No payment recorded yet.</p> : o.payments.map((p) => (
            <div key={p.id} className="between small"><span>{title(p.method)} {p.reference && <span className="muted">· {p.reference}</span>}</span><span className="money">{money(p.amount)}</span></div>
          ))}
          {!split && o.commissions.length > 0 && <><h3 className="mt">Commission</h3>{o.commissions.map((c) => <div key={c.id} className="between small"><span>{o.reseller?.full_name}</span><span className="row"><Badge status={c.status} /><span className="money">{money(c.amount)}</span></span></div>)}</>}
          {!split && o.settlements.length === 0 && projected.rows.length > 0 && (
            <>
              <h3 className="mt">Money on this order</h3>
              {projected.rows.map((r) => (
                <div key={r.name} className="between small"><span>{r.name} receives</span><span className="money">{money(r.theirs)}</span></div>
              ))}
              {comm > 0 && <div className="between small"><span>Affiliate commission</span><span className="money">{money(comm)}</span></div>}
              <div className="between small strong"><span>ZaMarket keeps</span><span className="money">{money(projected.ours)}</span></div>
              {n(o.delivery_fee) > 0 && <div className="between small"><span>Delivery charged</span><span className="money">{money(o.delivery_fee)}</span></div>}
              <p className="tiny muted mt">Expected, not yet owed. Nothing is payable until the order is completed.</p>
            </>
          )}
          {!split && o.settlements.length > 0 && <><h3 className="mt">Vendor payout</h3>{o.settlements.map((s) => <div key={s.id} className="between small"><span>{s.vendor?.business_name}</span><span className="row"><Badge status={s.status} /><span className="money">{money(s.net_payable)}</span></span></div>)}</>}
        </div>
      </div>

      {advanced && log?.length > 0 && (
        <div className="card">
          <h3 className="mb">History</h3>
          <div className="timeline">
            {log.map((l) => <div key={l.id} className="t"><span className="muted">{datetime(l.created_at)}</span><span>{title(l.action)}{l.new_value?.status ? ` → ${title(l.new_value.status)}` : ''}{l.reason ? ` — ${l.reason}` : ''}</span></div>)}
          </div>
        </div>
      )}

      {pay && <PayModal order={o} onClose={() => setPay(false)} onDone={async () => {
        setPay(false)
        if (['out_for_delivery', 'failed_delivery'].includes(o.status)) { await move('delivered'); await move('completed') }
        else if (o.status === 'delivered') await move('completed')
        else reload()
      }} />}
      {review && <ReviewRequest order={o} onClose={() => setReview(false)} />}
    </div>
  )
}

// One obvious next step. Everything unusual sits behind "Something went wrong".
function NextStep({ o, next, advanced, onMove, onPay, onReview, reason, setReason, settings }) {
  const [problem, setProblem] = useState(false)
  const paid = o.payment_status === 'paid'
  const closed = ['cancelled', 'refunded', 'returned'].includes(o.status)
  const steps = [
    { key: 'confirmed', label: 'Confirm order', note: 'You called the customer and they want it' },
    { key: 'paid', label: 'Payment received', note: 'Record how they paid' },
    { key: 'out_for_delivery', label: 'Out for delivery', note: 'On the way to the customer' },
    { key: 'delivered', label: 'Delivered, done', note: 'Stock, commissions and payouts are updated' },
  ]
  const doneUpTo = { pending: -1, customer_unreachable: -1, fraud_review: -1, confirmed: 0, payment_pending: 0, paid: 1, processing: 1, ready_for_dispatch: 1, out_for_delivery: 2, failed_delivery: 2, delivered: 3, completed: 4, cancelled: 4, refunded: 4, returned: 4 }[o.status] ?? -1

  let action = null
  if (o.status === 'pending' || o.status === 'customer_unreachable' || o.status === 'fraud_review') action = { label: 'Confirm order', run: () => onMove('confirmed'), note: 'Call the customer first, then confirm' }
  else if (!paid && ['confirmed', 'payment_pending'].includes(o.status)) action = { label: 'Payment received', run: onPay, note: 'Records the payment and marks the order paid' }
  else if (['confirmed', 'payment_pending', 'paid', 'processing', 'ready_for_dispatch'].includes(o.status)) action = { label: 'Out for delivery', run: () => onMove('out_for_delivery'), note: paid ? 'On the way to the customer' : 'Not paid yet — collect on delivery' }
  else if (o.status === 'out_for_delivery' || o.status === 'failed_delivery') action = paid
    ? { label: 'Delivered, done', run: async () => { await onMove('delivered'); await onMove('completed') }, note: 'Marks it delivered and finishes the order' }
    : { label: 'Delivered — record the payment', run: onPay, note: 'This order still shows unpaid. Record the cash or transfer, then it finishes.' }
  else if (o.status === 'delivered') action = paid
    ? { label: 'Finish this order', run: () => onMove('completed'), note: 'Updates stock, commissions and vendor payouts' }
    : { label: 'Record the payment', run: onPay, note: 'Then the order finishes on its own.' }

  return (
    <div className="card next-step">
      <div className="steps" aria-label="Order progress">
        {steps.map((st, i) => <span key={st.key} className={`step ${i <= doneUpTo ? 'done' : ''} ${i === doneUpTo + 1 ? 'now' : ''}`}><b>{i <= doneUpTo ? '✓' : i + 1}</b>{st.label}</span>)}
      </div>

      {closed ? <p className="muted small">This order was {title(o.status).toLowerCase()}. The money side has been reversed.</p>
        : o.status === 'completed' ? (
          <div className="stack-sm">
            {paid ? <p className="ok strong">This order is finished and paid.</p> : (
              <>
                <p className="warn strong">Finished, but no payment is recorded.</p>
                <p className="small muted">If the customer paid, record it so your money and affiliate commissions are right.</p>
                <button className="btn copper" onClick={onPay}>Record the payment</button>
              </>
            )}
            <div className="btn-row">
              <button className="btn buy" onClick={onReview}>Ask for a review</button>
              <a className="btn" href={`/admin/orders/${o.id}/receipt`}>Print receipt</a>
            </div>
          </div>
        ) : action ? (
          <div className="stack-sm">
            <button className="btn primary big-action" onClick={action.run}>{action.label}</button>
            <p className="small muted">{action.note}</p>
            {!paid && ['paid', 'processing', 'ready_for_dispatch', 'out_for_delivery'].includes(o.status) === false && o.status !== 'pending' && (
              <button className="btn sm ghost" onClick={onPay}>Record a payment now</button>
            )}
          </div>
        ) : null}

      <button type="button" className="btn sm ghost problem-toggle" onClick={() => setProblem(!problem)}>
        {problem ? 'Hide' : 'Something went wrong?'}
      </button>
      {problem && (
        <div className="stack-sm problem-box">
          <Input value={reason} onChange={setReason} placeholder="What happened? (saved to the order history)" />
          <div className="btn-row">
            {next.filter((x) => PROBLEM.includes(x)).map((st) => (
              <button key={st} className="btn danger sm" onClick={() => onMove(st)}>{{
                cancelled: 'Cancel order', refunded: 'Refund customer', returned: 'Customer returned it',
                failed_delivery: 'Delivery failed', customer_unreachable: "Can't reach customer", fraud_review: 'Looks suspicious',
              }[st] || title(st)}</button>
            ))}
          </div>
          <p className="tiny muted">Cancelling, refunding or a return puts stock back and reverses commissions and vendor payouts automatically.</p>
          {advanced && (
            <div className="btn-row" style={{ borderTop: '1px solid var(--line)', paddingTop: 8 }}>
              <span className="tiny muted" style={{ alignSelf: 'center' }}>All steps:</span>
              {next.filter((x) => !PROBLEM.includes(x)).map((st) => <button key={st} className="btn sm" onClick={() => onMove(st)}>{title(st)}</button>)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ReviewRequest({ order, onClose }) {
  const toast = useToast()
  const [link, setLink] = useState(null)
  const [failed, setFailed] = useState(null)
  const make = async () => {
    setFailed(null)
    const { data, error } = await supabase.rpc('review_link', { p_order: order.id })
    if (error) {
      const stale = /jwt|expired|401/i.test(error.message || '')
      if (stale) {
        const { data: renewed } = await supabase.auth.refreshSession()
        if (renewed?.session) {
          const retry = await supabase.rpc('review_link', { p_order: order.id })
          if (!retry.error) return setLink(retry.data)
        }
        return setFailed('Your sign-in expired. Sign out and back in, then try again.')
      }
      return setFailed(error.message)
    }
    setLink(data)
  }
  useEffect(() => { make() }, [order.id])
  const url = link ? `${window.location.origin}/rate/${link}` : ''
  const name = (order.customer?.full_name || '').split(' ')[0]
  const message = `Hi ${name}, thank you for your order from ZaMarket. If you have a moment, how did we do? ${url}`
  const wa = `https://wa.me/${String(order.customer?.phone || '').replace(/\D/g, '').replace(/^0/, '260')}?text=${encodeURIComponent(message)}`
  return (
    <Modal title="Ask for a review" onClose={onClose}>
      <div className="stack">
        <p className="small muted">One tap for the customer. No order number to type, and they can ignore it if they prefer.</p>
        {failed ? (
          <div className="stack-sm">
            <p className="small bad">{failed}</p>
            <button className="btn" onClick={make}>Try again</button>
          </div>
        ) : !link ? <Loading /> : (
          <>
            <div className="share-box">{message}</div>
            <CopyLine text={url} />
            <div className="btn-row">
              {order.customer?.phone && <a className="btn buy block" href={wa} target="_blank" rel="noreferrer" onClick={onClose}>Send on WhatsApp</a>}
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}

function PayModal({ order, onClose, onDone }) {
  const toast = useToast()
  const [f, setF] = useState({ method: 'cash', amount: order.total, reference: '' })
  const submit = async (e) => {
    e.preventDefault()
    const { error } = await supabase.rpc('record_payment', { p_order: order.id, p_method: f.method, p_amount: n(f.amount), p_reference: f.reference || null })
    if (error) return toast(error.message, true)
    toast('Payment recorded'); onDone()
  }
  return (
    <Modal title={`Record payment for #${order.order_number}`} onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <Field label="Method"><Select value={f.method} onChange={(v) => setF({ ...f, method: v })} options={PAYMENT_METHODS} /></Field>
        <Field label="Amount"><Input money value={f.amount} onChange={(v) => setF({ ...f, amount: v })} required /></Field>
        <Field label="Reference (transaction ID, optional)"><Input value={f.reference} onChange={(v) => setF({ ...f, reference: v })} /></Field>
        <button className="btn primary block">Save payment</button>
      </form>
    </Modal>
  )
}

// Manual sale: WhatsApp, phone, in person. Same order pipeline as online checkout.
export function ManualSale({ onClose, onDone, resellerCode }) {
  const toast = useToast()
  const { provinces, districts } = useLocations()
  const { data: products } = useData(() => q(supabase.from('public_products').select('id,name,price,stock_available,owner_type,fulfilment,lead_time_days,sales_model').neq('sales_model', 'negotiate').order('name')), [])
  const { data: offers } = useData(() => q(supabase.from('public_offers').select('id,name,type,product_id,units,deal_price').not('type', 'in', '(downsell)')), [])
  const [f, setF] = useState({ full_name: '', phone: '', province_id: '', district_id: '', area: '', address: '', channel: 'whatsapp', source: resellerCode ? `reseller:${resellerCode}` : 'whatsapp', notes: '' })
  const [items, setItems] = useState([{ product_id: '', offer_id: '', quantity: 1 }])
  // A WhatsApp buyer an affiliate sent: their message ends with "Ref: <code>".
  const { data: affs } = useData(() => (resellerCode ? Promise.resolve([]) : q(supabase.from('resellers').select('id,full_name,code').eq('status', 'approved').not('code', 'is', null).order('full_name'))), [resellerCode])
  const [sentBy, setSentBy] = useState('')
  const who = useWhoSent(resellerCode ? '' : f.phone)
  const [touched, setTouched] = useState(false)
  useEffect(() => { if (who?.code && !touched) setSentBy(who.code) }, [who?.code, touched])
  const [neededBy, setNeededBy] = useState('')
  const hasMto = items.some((it) => (products || []).find((p) => p.id === it.product_id)?.fulfilment === 'made_to_order')
  const set = (k) => (v) => setF((c) => ({ ...c, [k]: v, ...(k === 'province_id' ? { district_id: '' } : {}) }))
  const dlist = districts.filter((d) => String(d.province_id) === String(f.province_id))

  const submit = async (e) => {
    e.preventDefault()
    const clean = items.filter((i) => i.product_id)
    if (!clean.length) return toast('Add at least one product', true)
    const { data: made, error } = await supabase.rpc('place_order', {
      payload: {
        customer: { full_name: f.full_name, phone: f.phone, province_id: f.province_id || null, district_id: f.district_id || null, area: f.area, address: f.address },
        items: clean.map((i) => (i.offer_id ? { product_id: i.product_id, offer_id: i.offer_id, deals: Number(i.quantity) || 1 } : { product_id: i.product_id, quantity: Number(i.quantity) || 1 })),
        needed_by: hasMto ? neededBy || null : null,
        referral_code: resellerCode || sentBy || null, source: sentBy && !resellerCode ? `reseller:${sentBy}` : f.source, channel: f.channel, is_manual: true, notes: f.notes,
      },
    })
    if (error) return toast(error.message, true)
    toast('Sale recorded'); onDone(made?.order_id)
  }

  return (
    <Modal title="Record a sale" onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <p className="small muted">For sales made on WhatsApp, by phone or in person. Only the name is required — fill in the rest if you have it.</p>
        <div className="form-grid">
          <Field label="Customer name" hint="Enough to recognise them, e.g. 'Lady in blue, Soweto'"><Input value={f.full_name} onChange={set('full_name')} required /></Field>
          <Field label="Phone" hint="Leave empty for a walk-in customer"><Input value={f.phone} onChange={set('phone')} type="tel" /></Field>
          <Field label="Province (optional)"><Select value={f.province_id} onChange={set('province_id')} options={provinces.map((p) => [p.id, p.name])} placeholder="Choose" /></Field>
          <Field label="District (optional)"><Select value={f.district_id} onChange={set('district_id')} options={dlist.map((d) => [d.id, d.name])} placeholder="Choose" /></Field>
          <Field label="Area (optional)"><Input value={f.area} onChange={set('area')} /></Field>
          <Field label="Address (optional)"><Input value={f.address} onChange={set('address')} /></Field>
          <Field label="Where did the sale happen?"><Select value={f.channel} onChange={set('channel')} options={CHANNELS} /></Field>
          {!resellerCode && <Field label="Where did the customer come from?"><Select value={f.source} onChange={set('source')} options={SOURCES} /></Field>}
          {!resellerCode && <Field label="Sent by an affiliate?" hint="If their WhatsApp message ends with “Ref: …”, choose that affiliate so they are paid.">
            <Select value={sentBy} onChange={(v) => { setTouched(true); setSentBy(v) }} options={(affs || []).map((a) => [a.code, `${a.full_name} (${a.code})`])} placeholder="No affiliate" />
            {who && <small className="good">{whoSentNote(who)}</small>}
          </Field>}
        </div>
        <div className="stack-sm">
          <label className="strong small">Products</label>
          {items.map((it, i) => {
            const upd = (patch) => setItems(items.map((x, k) => (k === i ? { ...x, ...patch } : x)))
            const avail = (offers || []).filter((o) => o.product_id === it.product_id)
            const chosen = avail.find((o) => o.id === it.offer_id)
            return (
              <div key={i} className="card flat stack-sm" style={{ padding: 10 }}>
                <div className="row">
                  <select className="input" style={{ flex: 1 }} value={it.product_id} onChange={(e) => upd({ product_id: e.target.value, offer_id: '' })} required>
                    <option value="">Choose product</option>
                    {(products || []).map((p) => <option key={p.id} value={p.id}>{p.name} — {money(p.price)}{p.owner_type === 'founder' ? ` (${p.stock_available} in stock)` : ''}</option>)}
                  </select>
                  {items.length > 1 && <button type="button" className="btn sm ghost" onClick={() => setItems(items.filter((_, k) => k !== i))}>✕</button>}
                </div>
                <div className="row">
                  {avail.length > 0 && (
                    <select className="input" style={{ flex: 1 }} value={it.offer_id} onChange={(e) => upd({ offer_id: e.target.value })}>
                      <option value="">No offer</option>
                      {avail.map((o) => <option key={o.id} value={o.id}>{o.name} — {money(o.deal_price)}{o.units > 1 ? ` for ${o.units}` : ''}</option>)}
                    </select>
                  )}
                  <Input type="number" min="1" value={it.quantity} onChange={(v) => upd({ quantity: v })} style={{ width: 70 }} />
                  <span className="tiny muted">{chosen ? (chosen.units > 1 ? `deals (${chosen.units * (Number(it.quantity) || 1)} units)` : 'deals') : 'units'}</span>
                </div>
              </div>
            )
          })}
          <button type="button" className="btn sm" onClick={() => setItems([...items, { product_id: '', offer_id: '', quantity: 1 }])}>Add another product</button>
        </div>
        {hasMto && <Field label="Needed by" hint="Made-to-order items need a date"><Input type="date" value={neededBy} onChange={setNeededBy} required /></Field>}
        <Field label="Notes" hint="Flavours, messages or other details for made-to-order items"><Textarea value={f.notes} onChange={set('notes')} rows={2} /></Field>
        <button className="btn primary block">Record sale</button>
      </form>
    </Modal>
  )
}
