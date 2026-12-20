import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { track, orderTouch } from '../../lib/traffic'
import { useCart } from '../../lib/cart'
import { money, date, datetime } from '../../lib/format'
import { Field, Input, Select, Textarea, useToast, Loading } from '../../components/ui'
import { offerCopy, CHECKOUT_TYPES } from '../../lib/offers'
import { dateRules, checkDate, daysText, niceDate, LOCATION_TEXT, aheadPoints, aheadShort, isAhead, deliverByDate, itemCost } from '../../lib/madeToOrder'
import { useShopInfo } from '../../lib/departments'
import { trackBeginCheckout, trackPurchase } from '../../lib/analytics'
import { useAuth } from '../../lib/auth'
import { openAsk } from '../../lib/questions'
import { withRef } from '../../lib/waRef'
import { agreementPreview, AGREEMENT_TITLE } from '../../lib/agreements'
import { downloadDoc } from '../../lib/docDownload'
import { sized } from '../../lib/img'

// What the customer will actually be charged for delivery.
//
// Reading local_delivery_fee straight from settings shows the base figure and
// leaves out the delivery margin and any per-seller delivery fee, so the
// checkout quotes one number and the order charges another. delivery_charge()
// is the same function the order uses, so the two cannot drift apart. One trip
// has to reach the furthest seller in the basket, so the highest applies.
function useLocalFee(vendorIds = []) {
  const [fee, setFee] = useState(null)
  const key = vendorIds.filter(Boolean).sort().join(',')
  useEffect(() => {
    let alive = true
    const ids = key ? key.split(',') : []
    Promise.all(ids.length
      ? ids.map((id) => supabase.rpc('delivery_charge', { p_vendor: id }))
      : [supabase.rpc('delivery_charge')])
      .then((res) => {
        if (!alive) return
        const vals = res.map((r) => Number(r.data)).filter((n) => Number.isFinite(n))
        if (vals.length) setFee(Math.max(...vals))
      })
      .catch(() => {})
    return () => { alive = false }
  }, [key])
  return fee
}

export function useLocations() {
  const [provinces, setProvinces] = useState([])
  const [districts, setDistricts] = useState([])
  useEffect(() => {
    supabase.from('provinces').select('*').order('name').then(({ data }) => setProvinces(data || []))
    supabase.from('districts').select('*').order('name').then(({ data }) => setDistricts(data || []))
  }, [])
  return { provinces, districts }
}

function CartLine({ it, setQty, onRemove }) {
  const saving = (it.normalValue || it.price) - it.price
  return (
    <div className="card stack-sm cart-line">
      <div className="cart-line-top">
        {it.image ? <img className="cart-thumb" src={sized(it.image)} alt="" /> : <span className="cart-thumb" aria-hidden="true" />}
        <div className="cart-line-text">
          <div className="strong">{it.name}</div>
          {isAhead(it) && <div className="small co-preorder-tag">{aheadShort(it)}</div>}
          {it.fulfilment === 'request' && <div className="small bad">Not in stock yet: remove it and use "Request this item" on its page.</div>}
          {it.offer_name && <div className="offer-tag" style={{ marginTop: 2 }}>{it.offer_name}</div>}
          {it.choices && Object.entries(it.choices).map(([k, v]) => <div key={k} className="small">{k}: <span className="strong">{v}</span></div>)}
          {it.note && <div className="small">“{it.note}”</div>}
          {it.fulfilment === 'made_to_order' && <div className="tiny muted">Made to order{it.vendor_name ? ` by ${it.vendor_name}` : ''}</div>}
          {it.fulfilment === 'service' && <div className="tiny muted">Booking{it.duration_text ? `, ${it.duration_text}` : ''}{it.service_location ? `, ${LOCATION_TEXT[it.service_location].toLowerCase()}` : ''}</div>}
          <div className="small muted">
            {it.units > 1 ? `${it.units} units per deal · ${money(it.price)} per deal` : `${money(it.price)} each`}
            {saving > 0 && <span className="save"> · save {money(saving * it.qty)}</span>}
          </div>
        </div>
        <span className="money strong cart-line-total">{money(it.qty * it.price)}</span>
      </div>
      <div className="between">
        <div className="row">
          <button className="btn sm" aria-label="Fewer" onClick={() => (it.qty <= 1 ? onRemove(it) : setQty(it.key, it.qty - 1))}>−</button>
          <span className="strong">{it.qty}{it.units > 1 ? ` deal${it.qty > 1 ? 's' : ''}` : ''}</span>
          <button className="btn sm" aria-label="More" onClick={() => setQty(it.key, it.qty + 1)}>+</button>
        </div>
        <button className="btn sm ghost" onClick={() => onRemove(it)}>Remove</button>
      </div>
    </div>
  )
}

export function Cart() {
  const shopInfo = useShopInfo()
  const { items, setQty, subtotal, savings, add } = useCart()
  const [downsell, setDownsell] = useState(null)
  const onRemove = async (it) => {
    setQty(it.key, 0)
    if (it.offer_type === 'downsell') return
    const { data } = await supabase.from('public_offers').select('*').eq('product_id', it.id).eq('type', 'downsell').limit(1)
    if (data?.[0]) {
      const { data: prod } = await supabase.from('public_products').select('*').eq('id', it.id).maybeSingle()
      if (prod) setDownsell({ offer: data[0], product: prod })
    }
  }
  const takeDownsell = () => { add(downsell.product, 1, downsell.offer); setDownsell(null) }

  const downsellCard = downsell && (
    <div className="offer-card">
      <div className="offer-name">One more option: {downsell.offer.name}</div>
      <div className="small">{offerCopy(downsell.offer, downsell.product.name).get}</div>
      <div className="offer-price"><span className="price">{money(downsell.offer.deal_price)}</span><span className="was">{money(downsell.offer.normal_value)}</span></div>
      <div className="btn-row"><button className="btn copper" onClick={takeDownsell}>Add it back at this price</button><button className="btn ghost" onClick={() => setDownsell(null)}>No thanks</button></div>
    </div>
  )

  if (!items.length) return (
    <div className="empty-shop empty-state">
      {downsellCard}
      <h1>Your cart is empty</h1>
      <p>Choose a product to start your order.</p>
      <Link to="/search" className="btn primary">Browse products</Link>
    </div>
  )
  return (
    <div className="stack" style={{ maxWidth: 640 }}>
      <h1>Your cart</h1>
      {items.map((it) => <CartLine key={it.key} it={it} setQty={setQty} onRemove={onRemove} />)}
      {downsellCard}
      <div className="card cart-summary">
        {savings > 0 && <div className="between small"><span>You're saving</span><span className="save money">{money(savings)}</span></div>}
        <div className="between"><span className="strong">Subtotal</span><span className="strong money">{money(subtotal)}</span></div>
      </div>
      <p className="small muted">{shopInfo.deliveryIncluded ? 'Delivery in Lusaka District is included.' : 'Delivery in Lusaka District is added at checkout.'} For other areas we confirm the delivery cost with you by phone before anything is charged.</p>
      <Link className="btn primary block" to="/checkout">Continue to checkout</Link>
      <p className="cart-ask">Questions before you order? Delivery time, paying on delivery, a discount… <button type="button" className="linklike" onClick={() => openAsk()}>Ask us</button></p>
    </div>
  )
}

function Bumps() {
  const { items, add } = useCart()
  const [bumps, setBumps] = useState([])
  const inCart = items.map((i) => i.offer_id).filter(Boolean).join(',')
  useEffect(() => {
    (async () => {
      const { data: offers } = await supabase.from('public_offers').select('*').in('type', CHECKOUT_TYPES).limit(6)
      const list = (offers || []).filter((o) => !items.some((i) => i.offer_id === o.id))
      if (!list.length) return setBumps([])
      const { data: prods } = await supabase.from('public_products').select('*').in('id', list.map((o) => o.product_id))
      setBumps(list.map((o) => ({ offer: o, product: (prods || []).find((p) => p.id === o.product_id) })).filter((b) => b.product && !(b.product.owner_type === 'founder' && b.product.stock_available <= 0)).slice(0, 2))
    })()
  }, [inCart])
  if (!bumps.length) return null
  return (
    <div className="stack-sm">
      {bumps.map(({ offer: o, product: p }) => {
        const save = Number(o.normal_value) - Number(o.deal_price)
        return (
          <div key={o.id} className="bump">
            {p.images?.[0] ? <img src={sized(p.images[0])} alt="" /> : <div className="ph" />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="strong small">{o.type === 'upsell' ? 'Upgrade: ' : 'Add '}{p.name} for {money(o.deal_price)}</div>
              <div className="tiny muted">{o.name}{save > 0 ? ` · save ${money(save)}` : ''}</div>
            </div>
            <button type="button" className="btn sm copper" onClick={() => add(p, 1, o)}>Add</button>
          </div>
        )
      })}
    </div>
  )
}

// A coupon the customer was given. The database has the final say on whether
// it stands and what it is worth — this only shows them the answer before they
// commit, so the total on screen matches the one they will be charged.
function useCoupon(subtotal, phone, vendorId) {
  const [code, setCode] = useState('')
  const [applied, setApplied] = useState(null)   // { code, discount, label }
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  // A coupon checked against one basket must not survive a change to it.
  useEffect(() => { setApplied(null); setNote('') }, [subtotal, vendorId])

  const apply = async () => {
    const entered = code.trim()
    if (!entered) return
    setBusy(true)
    const { data, error } = await supabase.rpc('coupon_check', {
      p_code: entered, p_subtotal: subtotal, p_vendor: vendorId || null, p_phone: phone || null,
    })
    setBusy(false)
    if (error) { setApplied(null); return setNote('We could not check that code just now.') }
    if (!data?.ok) { setApplied(null); return setNote(data?.reason || 'We do not recognise that code.') }
    setApplied({ code: entered, discount: Number(data.discount) || 0, label: data.label })
    setNote('')
  }

  const clearCoupon = () => { setApplied(null); setCode(''); setNote('') }
  return { code, setCode, applied, note, busy, apply, clearCoupon }
}

function CouponRow({ coupon }) {
  const { code, setCode, applied, note, busy, apply, clearCoupon } = coupon
  const [open, setOpen] = useState(false)
  if (applied) {
    return (
      <div className="between small mt">
        <span>Coupon <b>{applied.code.toUpperCase()}</b>{applied.label ? <span className="muted"> · {applied.label}</span> : ''}
          {' '}<button type="button" className="linkish" onClick={clearCoupon}>Remove</button></span>
        <span className="save money">−{money(applied.discount)}</span>
      </div>
    )
  }
  if (!open && !code) {
    return <div className="mt"><button type="button" className="linkish small" onClick={() => setOpen(true)}>Have a coupon code?</button></div>
  }
  return (
    <div className="mt">
      <div className="row gap">
        <input
          className="input" value={code} autoFocus onChange={(e) => setCode(e.target.value)}
          placeholder="Coupon code" aria-label="Coupon code" autoComplete="off"
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply() } }}
        />
        <button type="button" className="btn" onClick={apply} disabled={busy || !code.trim()}>
          {busy ? 'Checking…' : 'Apply'}
        </button>
      </div>
      {note && <div className="tiny muted mt" role="status">{note}</div>}
    </div>
  )
}

export function Checkout() {
  const { items, subtotal, savings, payload, clear, refreshInfo, attribution, madeToOrder, needsAddress, needsDelivery, setChoice, touch } = useCart()
  const [booked, setBooked] = useState({})
  const rules = madeToOrder.length ? dateRules(madeToOrder) : null
  const [neededBy, setNeededBy] = useState('')
  const slotItems = items.filter((i) => i.fulfilment === 'service' && i.time_slots?.length)
  const missingTime = slotItems.find((i) => !i.choices?.Time)
  const dateError = rules ? checkDate(neededBy, rules) || (missingTime ? `Choose a time for ${missingTime.name}` : null) : null
  useEffect(() => { track('checkout', { path: '/checkout' }) }, [])
  useEffect(() => {
    if (!neededBy || !slotItems.length) return
    Promise.all(slotItems.map((i) => supabase.rpc('booked_slots', { p_product: i.id, p_date: neededBy }).then(({ data }) => [i.id, data])))
      .then((rows) => setBooked(Object.fromEntries(rows)))
  }, [neededBy, slotItems.map((i) => i.id).join(',')])
  const [fdOffers, setFdOffers] = useState([])
  const productIds = [...new Set(items.map((i) => i.id))].join(',')
  useEffect(() => {
    if (!productIds) return
    supabase.from('public_offers').select('product_id,config').eq('type', 'free_delivery').in('product_id', productIds.split(',')).then(({ data }) => setFdOffers(data || []))
  }, [productIds])
  useEffect(() => {
    if (!productIds || !refreshInfo) return
    supabase.from('public_products').select('*').in('id', productIds.split(',')).then(({ data }) => {
      if (data?.length) refreshInfo(Object.fromEntries(data.map((p) => [p.id, p])))
    })
  }, [productIds]) // eslint-disable-line react-hooks/exhaustive-deps
  const freeDelivery = fdOffers.some((o) => subtotal >= Number(o.config?.minSpend || 0))
  const fdNext = !freeDelivery && fdOffers.length ? Math.min(...fdOffers.map((o) => Number(o.config?.minSpend || 0))) : null
  const { provinces, districts } = useLocations()
  const nav = useNavigate()
  const toast = useToast()
  const { settings } = useAuth()
  const [busy, setBusy] = useState(false)
  // If placing the order fails, the reason is kept for the team (in Leads)
  // and the customer can send the same order on WhatsApp in one tap.
  const [failed, setFailed] = useState('')
  const [agent, setAgent] = useState({})
  const [f, setF] = useState({ full_name: '', phone: '', email: '', province_id: '', district_id: '', area: '', address: '', instructions: '' })
  // "Who told you about ZaMarket?" Shown only when no affiliate link was
  // opened on this phone, so an affiliate whose link was opened on another
  // phone, or who told the customer in person, still gets the credit.
  // As they type, approved affiliates whose name or link handle starts with
  // it are offered to tap (first name, initial and handle only), so the credit
  // is set automatically with no work for the team.
  const [toldBy, setToldBy] = useState('')
  const [toldPick, setToldPick] = useState(null)
  const [toldList, setToldList] = useState([])
  const linkedRef = attribution?.()?.referral_code || null
  useEffect(() => {
    const t = toldBy.trim()
    if (linkedRef || toldPick || t.length < 2) { setToldList([]); return }
    let alive = true
    const timer = setTimeout(() => {
      supabase.rpc('affiliate_suggest', { p_text: t }).then(({ data }) => { if (alive) setToldList(Array.isArray(data) ? data : []) }, () => {})
    }, 250)
    return () => { alive = false; clearTimeout(timer) }
  }, [toldBy, toldPick, linkedRef])
  // Most orders are in Lusaka, so Lusaka is filled in to start with; anyone
  // elsewhere just changes it.
  useEffect(() => {
    if (f.province_id || !provinces.length) return
    const prov = provinces.find((p) => /lusaka/i.test(p.name))
    if (!prov) return
    const dist = districts.find((d) => String(d.province_id) === String(prov.id) && /^lusaka( district)?$/i.test(String(d.name).trim()))
    setF((c) => (c.province_id ? c : { ...c, province_id: prov.id, district_id: dist ? dist.id : '' }))
  }, [provinces, districts, f.province_id])
  // The districts can arrive after the provinces: fill in Lusaka once they do.
  const autoDistrict = useRef(false)
  useEffect(() => {
    if (autoDistrict.current || f.district_id || !f.province_id || !districts.length) return
    const prov = provinces.find((p) => String(p.id) === String(f.province_id))
    if (!prov || !/lusaka/i.test(prov.name)) return
    const dist = districts.find((d) => String(d.province_id) === String(prov.id) && /^lusaka( district)?$/i.test(String(d.name).trim()))
    if (dist) { autoDistrict.current = true; setF((c) => (c.district_id ? c : { ...c, district_id: dist.id })) }
  }, [provinces, districts, f.province_id, f.district_id])
  // If they stop before placing the order, the team can follow up.
  useEffect(() => {
    const digits = (f.phone || '').replace(/\D/g, '')
    if (!f.full_name.trim() || digits.length < 9) return
    const t = setTimeout(() => {
      const args = {
        p_name: f.full_name.trim(), p_phone: f.phone,
        p_items: items.map((i) => `${i.qty} × ${i.name}`).join(', ').slice(0, 180),
        p_campaign_code: touch?.type === 'campaign' ? touch.code : null,
        p_store: touch?.type === 'store' ? touch.code : touch?.store || null,
      }
      // The affiliate who sent them keeps the credit even if they stop here.
      const ref = attribution?.()?.referral_code || null
      supabase.rpc('capture_checkout_lead', ref ? { ...args, p_ref: ref } : args)
        .then(({ error }) => { if (error && ref) supabase.rpc('capture_checkout_lead', args) }, () => {})
    }, 1500)
    return () => clearTimeout(t)
  }, [f.full_name, f.phone])
  const set = (k) => (v) => setF((c) => ({ ...c, [k]: v, ...(k === 'province_id' ? { district_id: '' } : {}) }))
  const dlist = districts.filter((d) => String(d.province_id) === String(f.province_id))
  const district = districts.find((d) => String(d.id) === String(f.district_id))
  const local = district?.is_local_zone
  const shop = useShopInfo()
  const localFee = useLocalFee(items.map((i) => i.vendor_id))
  // A seller's own coupon only applies when the whole basket is theirs, which
  // is the same rule place_order applies when it works the discount out again.
  const basketVendors = [...new Set(items.map((i) => i.vendor_id).filter(Boolean))]
  const basketVendor = basketVendors.length === 1 ? basketVendors[0] : null
  const coupon = useCoupon(subtotal, f.phone, basketVendor)
  const discount = coupon.applied?.discount || 0
  const fee = needsDelivery && local && !shop.deliveryIncluded ? (freeDelivery ? 0 : (localFee ?? 0)) : 0
  const deposit = items.find((i) => i.offer_type === 'payment_plan')
  const salamLines = items.filter((i) => i.fulfilment === 'salam')
  const wakalaLines = items.filter((i) => i.fulfilment === 'wakala')
  const requestLines = items.filter((i) => i.fulfilment === 'request')
  // Order ahead and We buy it for you are written agreements: the buyer reads
  // and ticks them here, and gets the written copy by email once they pay.
  const agreementLines = items.filter((i) => i.fulfilment === 'salam' || i.fulfilment === 'wakala')

  // Sent once when the checkout is opened with something in the basket. The
  // gap between this and the purchase event is the abandonment rate, which is
  // the number worth watching in the first weeks.
  const announced = useRef(false)
  useEffect(() => {
    if (announced.current || !items.length) return
    announced.current = true
    trackBeginCheckout(items, subtotal)
  }, [items, subtotal])

  if (!items.length) return <div className="card empty"><h3>Your cart is empty</h3><Link to="/">Browse products</Link></div>

  const submit = async (e) => {
    e.preventDefault()
    if (dateError) return toast(dateError, true)
    setBusy(true)
    // "Who told you": a tapped suggestion is the affiliate. A name typed without
    // tapping still counts when it matches exactly one approved affiliate.
    const told = !linkedRef && toldBy.trim() ? toldBy.trim().slice(0, 60) : ''
    let toldCode = !linkedRef && toldPick ? toldPick.code : null
    if (told && !toldCode) { try { const { data: m } = await supabase.rpc('match_affiliate', { p_text: told }); toldCode = typeof m === 'string' && m ? m : null } catch { toldCode = null } }
    const { data, error } = await supabase.rpc('place_order', {
      payload: {
        needed_by: rules ? neededBy : null,
        customer: { ...f, province_id: f.province_id || null, district_id: f.district_id || null },
        items: payload(),
        // The code only; the database works out whether it stands and what it
        // is worth. Whatever the page showed is a preview, never the charge.
        coupon: coupon.applied?.code || null,
        // Every agreement box is required, so reaching here means all were ticked.
        ...(agreementLines.length ? { terms_agreed: agreementLines.every((l) => agent[l.key]) } : {}),
        // attribution() already carries the channel the visitor arrived
        // through. A hard-coded 'marketplace' used to sit here, after the
        // spread, which quietly overwrote it — every order was recorded as
        // having come from nowhere in particular.
        ...attribution(),
        ...(toldCode ? { referral_code: toldCode, source: `reseller:${toldCode}` } : {}),
        ...(told ? { notes: `Customer says ${told} told them about ZaMarket.` } : {}),
      },
    })
    setBusy(false)
    if (error) {
      const why = String(error.message || 'unknown').slice(0, 120)
      setFailed(why)
      toast(why, true)
      const lines = items.map((i) => `${i.qty} × ${i.name}`).join(', ')
      const ref = attribution?.()?.referral_code || null
      const args = { p_name: f.full_name.trim(), p_phone: f.phone, p_items: `ORDER FAILED (${why}): ${lines}`.slice(0, 180), p_campaign_code: null, p_store: null }
      supabase.rpc('capture_checkout_lead', ref ? { ...args, p_ref: ref } : args).then(({ error: e2 }) => { if (e2 && ref) supabase.rpc('capture_checkout_lead', args) }, () => {})
      return
    }
    setFailed('')
    trackPurchase(data.order_number, data.total, items)
    track('order', { path: '/checkout' })
    orderTouch(data.order_number)
    // Ask the server to announce the order. Deliberately not awaited and
    // deliberately allowed to fail: the customer must never wait on it, and
    // a notification that does not send must never break a real order. If
    // this call is lost the database webhook announces it a moment later,
    // and the claim in the database stops it being announced twice.
    fetch('/api/order-alert', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ order_number: data.order_number }),
    }).catch(() => {})
    clear()
    nav(`/order/${data.order_number}?local=${data.is_local ? 1 : 0}&total=${data.total}`)
  }

  return (
    <form onSubmit={submit} className="stack co-form" style={{ maxWidth: 640 }}>
      <h1>Checkout</h1>
      {/* What you are buying and what it costs, at the top, before the form. */}
      <details className="co-summary">
        <summary>
          <span>Your order · {items.reduce((n, i) => n + i.qty, 0)} item{items.reduce((n, i) => n + i.qty, 0) === 1 ? '' : 's'}</span>
          <b className="money">{money(Math.max(subtotal - discount, 0) + fee)}</b>
        </summary>
        <div className="co-summary-list">
          {items.map((i) => (
            <div key={i.key} className="co-line">
              {i.image ? <img src={sized(i.image)} alt="" /> : <span className="co-line-ph" aria-hidden="true" />}
              <span>{i.qty} × {i.name}{isAhead(i) && <em className="co-line-pre"> · {aheadShort(i)}</em>}</span>
              <span className="money">{money(i.qty * i.price)}</span>
            </div>
          ))}
        </div>
      </details>
      {items.filter((l) => l.fulfilment === 'salam').map((l) => (
        <div key={l.key || l.product_id} className="co-preorder">
          <strong>{l.name}: order ahead</strong>
          <ul className="bb-points">{aheadPoints(l).map((t) => <li key={t}>{t}</li>)}</ul>
          {l.salam_spec && <span className="co-spec"><b>Exactly what you get:</b> {l.salam_spec}</span>}
          <details className="co-agr"><summary>Read the {AGREEMENT_TITLE.salam}</summary><ol>{agreementPreview(l).map((t) => <li key={t}>{t}</li>)}</ol></details>
          <label className="co-agree"><input type="checkbox" checked={!!agent[l.key]} onChange={(e) => setAgent((a) => ({ ...a, [l.key]: e.target.checked }))} required />
            <span>I have read and agree to the Order ahead agreement with {l.vendor_name || 'the seller'}. I pay the full price now and receive the item by the agreed date.</span></label>
        </div>
      ))}
      {wakalaLines.map((l) => (
        <div key={l.key || l.product_id} className="co-preorder">
          <strong>{l.name}: we buy it for you</strong>
          <span className="co-breakdown">Item money, held for you: <b>{money(itemCost(l) * l.qty)}</b> · Service fee: <b>{money((Number(l.wakala_fee) || 0) * l.qty)}</b></span>
          <span className="small muted">You see the supplier's receipt. If it costs less, you get the difference back.</span>
          <details className="co-agr"><summary>Read the {AGREEMENT_TITLE.wakala}</summary><ol>{agreementPreview(l).map((t) => <li key={t}>{t}</li>)}</ol></details>
          <label className="co-agree"><input type="checkbox" checked={!!agent[l.key]} onChange={(e) => setAgent((a) => ({ ...a, [l.key]: e.target.checked }))} required />
            <span>I have read and agree to the We-buy-it-for-you agreement: I appoint {l.vendor_name || 'the seller'} to buy this item for me as my agent: the item money is used only to buy it for me, and the service fee is their payment.</span></label>
        </div>
      ))}
      {requestLines.length > 0 && (
        <div className="co-preorder co-blocked" role="alert">
          <strong>Not in stock yet</strong>
          <span>{requestLines.map((l) => l.name).join(', ')} {requestLines.length > 1 ? 'are' : 'is'} not in stock, so {requestLines.length > 1 ? 'they' : 'it'} can't be ordered yet. Remove {requestLines.length > 1 ? 'them' : 'it'} from the cart and tap "Request this item" on the product page: the seller tells you when it arrives.</span>
        </div>
      )}
      <p className="co-required-note">Boxes marked <b style={{ color: '#FF453A' }}>*</b> must be filled in.</p>
      <div className="card form-grid">
        <Field label="Full name" span><Input value={f.full_name} onChange={set('full_name')} required autoComplete="name" placeholder="Your first and last name" /></Field>
        <Field label="Phone number" hint="We'll call or WhatsApp this number to confirm"><Input value={f.phone} onChange={set('phone')} type="tel" inputMode="tel" required autoComplete="tel" placeholder="e.g. 097 123 4567" /></Field>
        {agreementLines.length
          ? <Field label="Email" hint="We email your written agreement here once you pay"><Input value={f.email} onChange={set('email')} type="email" autoComplete="email" required /></Field>
          : <Field label="Email (optional)"><Input value={f.email} onChange={set('email')} type="email" autoComplete="email" /></Field>}
        <Field label="Province"><Select value={f.province_id} onChange={set('province_id')} options={provinces.map((p) => [p.id, p.name])} placeholder="Choose province" required /></Field>
        <Field label="District"><Select value={f.district_id} onChange={set('district_id')} options={dlist.map((d) => [d.id, d.name])} placeholder={f.province_id ? 'Choose district' : 'Choose province first'} required /></Field>
        <Field label="Area / township"><Input value={f.area} onChange={set('area')} placeholder="e.g. Kabulonga" /></Field>
        <Field label={needsDelivery ? 'Delivery address' : 'Address for the service'} span><Input value={f.address} onChange={set('address')} placeholder="Street, plot or house number, landmark" required={needsAddress} /></Field>
        <Field label="Delivery instructions (optional)" span><Textarea value={f.instructions} onChange={set('instructions')} rows={2} /></Field>
        {!linkedRef && (
          <Field label="Who told you about ZaMarket? (optional)" hint="If a ZaMarket affiliate sent you, type their name and tap it" span>
            <Input value={toldBy} onChange={(v) => { setToldPick(null); setToldBy(v) }} maxLength={60} placeholder="e.g. Moses" autoComplete="off" />
            {toldList.length > 0 && (
              <div className="row" style={{ gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                {toldList.map((a) => (
                  <button key={a.code} type="button" className="btn sm ghost" onClick={() => { setToldPick(a); setToldBy(a.label); setToldList([]) }}>{a.label}</button>
                ))}
              </div>
            )}
          </Field>
        )}
      </div>

      {rules && (
        <div className="card stack-sm">
          <h3>{madeToOrder.every((l) => l.fulfilment === 'service') ? 'When would you like to book?' : 'When do you need it?'}</h3>
          <p className="small muted">{madeToOrder.map((l) => l.name).join(', ')} {madeToOrder.length > 1 ? 'need' : 'needs'} a date. {rules.lead > 0 ? `Order at least ${rules.lead} day${rules.lead > 1 ? 's' : ''} ahead. ` : ''}Available {daysText(rules.allowed)}.</p>
          {rules.allowed.length === 0 ? (
            <p className="small bad">These items are made on different days, so they can't be delivered together. Please order them separately.</p>
          ) : (
            <>
              <input className="input" type="date" required min={rules.min} value={neededBy} onChange={(e) => setNeededBy(e.target.value)} />
              {neededBy && checkDate(neededBy, rules) && <div className="small bad">{checkDate(neededBy, rules)}</div>}
              {!neededBy && rules.first && <button type="button" className="btn sm" onClick={() => setNeededBy(rules.first)}>Earliest: {niceDate(rules.first)}</button>}
              {neededBy && !checkDate(neededBy, rules) && slotItems.map((i) => {
                const b = booked[i.id]
                return (
                  <div key={i.key} className="field">
                    <label>Time for {i.name}</label>
                    <div className="chips wrap">
                      {i.time_slots.map((t) => {
                        const full = b && (Number(b.slots?.[t] || 0) >= Number(b.capacity || 1))
                        return <button key={t} type="button" disabled={full} className={`chip ${i.choices?.Time === t ? 'on' : ''}`} onClick={() => setChoice(i.key, 'Time', t)} title={full ? 'Already booked' : ''}>{t}{full ? ' · booked' : ''}</button>
                      })}
                    </div>
                  </div>
                )
              })}
            </>
          )}
        </div>
      )}

      <Bumps />

      <div className="card">
        {items.map((i) => (
          <div key={i.key} className="between small">
            <span>{i.qty} × {i.name}{i.offer_name ? <span className="muted"> · {i.offer_name}</span> : ''}</span>
            <span className="money">{money(i.qty * i.price)}</span>
          </div>
        ))}
        {savings > 0 && <div className="between small mt"><span>Offer savings</span><span className="save money">−{money(savings)}</span></div>}
        <div className="between small mt">
          <span>Delivery</span>
          <span>{!needsDelivery ? 'Not needed' : !f.district_id ? <span className="muted">{shop.deliveryIncluded ? 'Included in Lusaka District' : 'Shown when you choose your district'}</span> : local && shop.deliveryIncluded ? <span className="save">Included</span> : local ? (freeDelivery ? <span className="save">Free</span> : localFee == null ? '…' : money(localFee)) : 'Confirmed by phone'}</span>
        </div>
        {fdNext != null && (!f.district_id || local) && <div className="tiny save">Add {money(fdNext - subtotal)} more for free delivery in Lusaka</div>}
        <CouponRow coupon={coupon} />
        <div className="between strong mt"><span>Estimated total</span><span className="money">{money(Math.max(subtotal - discount, 0) + fee)}{needsDelivery && f.district_id && !local ? ' + delivery to confirm' : ''}</span></div>
        {deposit && <div className="tiny muted mt">Deposit plan: you'll pay a deposit when we confirm, the rest on delivery.</div>}
      </div>
      {needsDelivery && f.district_id && !local && (
        <div className="card flat small">You're outside our standard Lusaka delivery area. Place the order anyway. We'll call to confirm whether we can deliver and what it will cost before you pay anything.</div>
      )}
      <p className="small muted">
        You pay nothing now. We call or WhatsApp you to confirm the total, including delivery, before anything is paid.
        {salamLines.length > 0 && ` Order-ahead items are paid in full by mobile money when we confirm, and the seller orders only after that. The delivery date is fixed on the day you pay${salamLines.length === 1 && deliverByDate(salamLines[0]) ? ` (pay today: ${deliverByDate(salamLines[0])})` : ''}.`}
      </p>
      <button className="btn primary block co-place" disabled={busy || requestLines.length > 0 || (rules && rules.allowed.length === 0)}>
        {busy ? <><span className="btn-spin" aria-hidden="true" /> Placing order…</> : `Place order · ${money(Math.max(subtotal - discount, 0) + fee)}`}
      </button>
      {failed && (
        <div className="card" role="alert" style={{ borderColor: 'var(--warn, #f59e0b)' }}>
          <strong>Your order did not go through.</strong>
          <p className="small">{failed}</p>
          {settings?.company_whatsapp && (
            <a className="btn buy block" target="_blank" rel="noreferrer"
              href={`https://wa.me/${String(settings.company_whatsapp).replace(/\D/g, '').replace(/^0/, '260')}?text=${encodeURIComponent(withRef(`Hi ZaMarket, I'd like to order: ${items.map((i) => `${i.qty} × ${i.name}`).join(', ')}. My name is ${f.full_name || '…'}, ${[f.area, district?.name].filter(Boolean).join(', ')}.`, attribution?.()?.referral_code))}`}>
              Send this order on WhatsApp instead
            </a>
          )}
        </div>
      )}
    </form>
  )
}

export function OrderConfirmed() {
  const { number } = useParams()
  const [sp] = useSearchParams()
  const local = sp.get('local') === '1'
  const total = sp.get('total')
  const code = sp.get('v')

  // Scanned from a receipt: show what was bought, not "we'll call you shortly".
  if (code) return <OrderVerify number={number} code={code} />

  return (
    <div className="card stack" style={{ maxWidth: 560, margin: '24px auto', textAlign: 'center', padding: 28 }}>
      <div style={{ fontSize: 40 }}>✓</div>
      <h1>Order #{number} received</h1>
      {total && <div className="strong">Order total {money(total)}{local ? '' : ' + delivery'}</div>}
      <p>We'll contact you shortly to confirm your order and payment. {local ? "Once everything is confirmed, we'll arrange delivery to you." : "Since you're outside Lusaka District, we'll also confirm the delivery cost with you first."}</p>
      <p className="small muted">Keep your phone nearby. We usually call within a few hours.</p>
      <Link className="btn primary" to="/">Back to the store</Link>
      <InviteCard orderNumber={number} />
    </div>
  )
}

const STATUS_WORDS = {
  pending: 'Waiting for us to confirm it with you',
  confirmed: 'Confirmed with you',
  payment_pending: 'Waiting for payment',
  paid: 'Paid',
  processing: 'Being prepared',
  ready_for_dispatch: 'Ready to go out',
  out_for_delivery: 'On the way to you',
  delivered: 'Delivered',
  completed: 'Finished',
  cancelled: 'Cancelled',
  refunded: 'Refunded',
}

function OrderVerify({ number, code }) {
  const [data, setData] = useState(null)
  const [pdf, setPdf] = useState('')
  const receipt = async () => {
    setPdf('busy')
    try { await downloadDoc('receipt', { ref: number, key: code }); setPdf('') } catch (e) { setPdf(e.message) }
  }
  useEffect(() => {
    supabase.rpc('order_verify', { p_number: Number(number), p_code: code }).then(({ data: d }) => setData(d || { found: false }))
  }, [number, code])

  if (!data) return <Loading />
  if (!data.found) return (
    <div className="card stack" style={{ maxWidth: 520, margin: '24px auto', textAlign: 'center', padding: 28 }}>
      <h1>We can't find that order</h1>
      <p className="muted">The code on this receipt doesn't match an order. Check the link, or call us and read out the order number.</p>
      <Link className="btn primary" to="/">Go to ZaMarket</Link>
    </div>
  )

  return (
    <div className="card stack" style={{ maxWidth: 520, margin: '24px auto', padding: 26 }}>
      <div className="between">
        <div>
          <h1 style={{ fontSize: '1.4rem' }}>Order ZM-{String(data.order_number).padStart(6, '0')}</h1>
          <p className="small muted">Placed {date(data.placed_on)} · sold by {data.seller}</p>
        </div>
        <span className="verified-badge">✓ Genuine ZaMarket order</span>
      </div>

      <div className="mini-table">
        {(data.items || []).map((i, k) => (
          <div key={k} className="mini-row"><span className="grow">{i.qty} × {i.name}</span><span className="strong">{money(i.line)}</span></div>
        ))}
      </div>
      <div className="between"><span className="muted">Delivery</span><span>{Number(data.delivery_fee) > 0 ? money(data.delivery_fee) : 'Included'}</span></div>
      <div className="between strong" style={{ fontSize: '1.15rem' }}><span>Total</span><span>{money(data.total)}</span></div>

      <div className="card flat stack-sm">
        <div className="between"><span className="muted small">Where it is</span><strong>{STATUS_WORDS[data.status] || data.status}</strong></div>
        <div className="between"><span className="muted small">Payment</span><strong>{data.payment_status === 'paid' ? 'Paid in full' : data.payment_status === 'part_paid' ? 'Part paid' : 'Not yet paid'}</strong></div>
      </div>
      {data.payment_status === 'paid' && (
        <div className="stack-sm">
          <button className="btn" disabled={pdf === 'busy'} onClick={receipt}>{pdf === 'busy' ? 'Preparing…' : 'Download receipt (PDF)'}</button>
          {pdf && pdf !== 'busy' && <p className="tiny muted">{pdf === 'That document could not be found.' ? 'The receipt is being prepared. Try again in a minute.' : pdf}</p>}
        </div>
      )}

      {(data.timeline || []).length > 0 && (
        <ol className="track">
          {data.timeline.map((t, i) => {
            const next = data.timeline.findIndex((x) => !x.done)
            const now = next === i
            return (
              <li key={t.label} className={t.done ? 'done' : now ? 'now' : ''}>
                <span className="track-dot" aria-hidden />
                <span className="track-text">
                  <strong>{t.label}</strong>
                  <span className="tiny muted">{t.at ? datetime(t.at) : t.note}</span>
                </span>
              </li>
            )
          })}
        </ol>
      )}

      <p className="tiny muted">This page shows only what was bought and what it cost. Nothing about you is shown here. If something is wrong, call us with this order number.</p>
      <Link className="btn primary" to="/">Shop on ZaMarket</Link>
    </div>
  )
}

function InviteCard({ orderNumber }) {
  const toast = useToast()
  const [phone, setPhone] = useState('')
  const [invite, setInvite] = useState(null)
  const [busy, setBusy] = useState(false)
  const get = async (e) => {
    e.preventDefault()
    setBusy(true)
    const { data, error } = await supabase.rpc('get_invite', { p_phone: phone, p_order_number: Number(orderNumber) })
    setBusy(false)
    if (error) return toast(error.message, true)
    setInvite(data)
  }
  const link = invite ? `${window.location.host}/invite/${invite.code}` : ''
  const message = invite ? `I just ordered from ZaMarket in Lusaka. Have a look: https://${link}` : ''
  const copy = async () => { try { await navigator.clipboard.writeText(`https://${link}`); toast('Link copied') } catch { toast('Could not copy', true) } }
  return (
    <div className="invite-card">
      <h2>Invite a friend</h2>
      {!invite ? (
        <>
          <p>When a friend places their first order through your link and it's delivered, you get a reward.</p>
          <form onSubmit={get} className="invite-form">
            <input className="input" type="tel" required placeholder="Phone number you ordered with" value={phone} onChange={(e) => setPhone(e.target.value)} />
            <button className="btn buy" disabled={busy}>{busy ? 'Getting link…' : 'Get my link'}</button>
          </form>
        </>
      ) : (
        <>
          <p>Your link. Earn {money(invite.reward)} for every friend's first completed order.</p>
          <div className="invite-link">{link}</div>
          <div className="btn-row" style={{ justifyContent: 'center' }}>
            <a className="btn buy" href={`https://wa.me/?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">Share on WhatsApp</a>
            <button type="button" className="btn" onClick={copy}>Copy link</button>
          </div>
        </>
      )}
    </div>
  )
}

export function ReviewPage() {
  const toast = useToast()
  const nav = useNavigate()
  const [f, setF] = useState({ order: '', phone: '', product: 5, vendor: 5, delivery: 5, marketplace: 5, comment: '' })
  const set = (k) => (v) => setF((c) => ({ ...c, [k]: v }))
  const submit = async (e) => {
    e.preventDefault()
    const { error } = await supabase.rpc('submit_review', {
      p_order_number: Number(f.order), p_phone: f.phone, p_comment: f.comment,
      p_ratings: { product: Number(f.product), vendor: Number(f.vendor), delivery: Number(f.delivery), marketplace: Number(f.marketplace) },
    })
    if (error) return toast(error.message, true)
    toast('Thank you for your review')
    nav('/')
  }
  const stars = [5, 4, 3, 2, 1].map((s) => [s, `${s} star${s > 1 ? 's' : ''}`])
  return (
    <form onSubmit={submit} className="stack" style={{ maxWidth: 520 }}>
      <h1>Rate your order</h1>
      <div className="card form-grid">
        <Field label="Order number"><Input value={f.order} onChange={set('order')} type="number" required /></Field>
        <Field label="Phone used on the order"><Input value={f.phone} onChange={set('phone')} type="tel" required /></Field>
        <Field label="Product"><Select value={f.product} onChange={set('product')} options={stars} /></Field>
        <Field label="Seller"><Select value={f.vendor} onChange={set('vendor')} options={stars} /></Field>
        <Field label="Delivery"><Select value={f.delivery} onChange={set('delivery')} options={stars} /></Field>
        <Field label="Overall experience"><Select value={f.marketplace} onChange={set('marketplace')} options={stars} /></Field>
        <Field label="Comment (optional)" span><Textarea value={f.comment} onChange={set('comment')} /></Field>
      </div>
      <button className="btn primary block">Send review</button>
    </form>
  )
}
