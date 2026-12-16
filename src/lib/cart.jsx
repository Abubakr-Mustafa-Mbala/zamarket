import { track } from './traffic'
import { createContext, useContext, useEffect, useState } from 'react'

import { validAttributionTouch, attributionFrom } from './referralExpiry'
import { storedChannel } from './channel'

const Ctx = createContext(null)
const KEY = 'zm-cart'

// A cart line is either a plain product (qty = units) or an offer deal (qty = number of deals).
// Prices here are for display; the database recalculates everything when the order is placed.
function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '[]')
    // A damaged or old saved cart must never show "NaN" or crash the page:
    // drop lines with no product, and give every line a whole quantity.
    return (Array.isArray(saved) ? saved : [])
      .filter((i) => i && typeof i === 'object' && (i.id || i.key))
      .map((i) => ({ units: 1, ...i, key: i.key || i.id, qty: Math.max(1, Math.round(Number(i.qty)) || 1) }))
  } catch { return [] }
}

export function CartProvider({ children }) {
  const [items, setItems] = useState(load)
  // Who gets credit. The affiliate who brought the visitor (/r/...) is kept on
  // its own, for 30 days, so a later shop, campaign or giveaway link cannot
  // replace them; only another affiliate's link does. Other links (a shop's own
  // link, /go/ campaigns, invites) are kept separately for reporting.
  const readJson = (k) => { try { return JSON.parse(localStorage.getItem(k) || 'null') } catch { return null } }
  const readAff = () => {
    const a = readJson('zm-aff')
    if (validAttributionTouch(a) && a.type === 'reseller') return a
    // Before this change the affiliate lived in zm-touch: carry it over once.
    const t = readJson('zm-touch')
    if (validAttributionTouch(t) && t.type === 'reseller') { localStorage.setItem('zm-aff', JSON.stringify(t)); return t }
    return null
  }
  const readTouch = () => {
    const t = readJson('zm-touch')
    if (validAttributionTouch(t) && t.type !== 'reseller') return t
    // Legacy codes have no trustworthy timestamp: do not extend their attribution window.
    if (localStorage.getItem('zm-ref')) localStorage.removeItem('zm-ref')
    return null
  }
  const [aff, setAffState] = useState(readAff)
  const [touch, setTouchState] = useState(readTouch)
  const setTouch = (t) => { const v = { ...t, at: Date.now() }; localStorage.setItem('zm-touch', JSON.stringify(v)); localStorage.removeItem('zm-ref'); setTouchState(v) }
  const setAff = (code) => { const v = { type: 'reseller', code, at: Date.now() }; localStorage.setItem('zm-aff', JSON.stringify(v)); localStorage.removeItem('zm-ref'); setAffState(v) }
  const ref = aff?.code || ''
  useEffect(() => { localStorage.setItem(KEY, JSON.stringify(items)) }, [items])

  // offer: a public_offers row (optional); extra: { choices: {Flavour: 'Vanilla'}, note: 'Happy birthday' }
  const add = (product, qty = 1, offer = null, extra = {}) => { track('cart', { product: product?.id }); return addItem(product, qty, offer, extra) }
  const addItem = (product, qty = 1, offer = null, extra = {}) => setItems((cur) => {
    const choices = extra.choices || {}
    const note = (extra.note || '').trim()
    const pkg = extra.package || null
    const detail = Object.keys(choices).length || note ? `:${JSON.stringify(choices)}:${note}` : ''
    const key = (offer ? `${product.id}:${offer.id}` : product.id) + (pkg ? `:pkg:${pkg.id}` : '') + detail
    const i = cur.findIndex((x) => x.key === key)
    if (i >= 0) return cur.map((x, k) => (k === i ? { ...x, qty: x.qty + qty } : x))
    const line = {
      key, id: product.id, name: product.name, image: product.images?.[0] || null, qty,
      price: Number(product.price), units: 1, normalValue: Number(product.normal_price || product.price),
      choices, note,
      fulfilment: product.fulfilment || 'in_stock', lead_time_days: product.lead_time_days || 0,
      salam_days: product.salam_days ?? null, salam_spec: product.salam_spec ?? null, wakala_fee: product.wakala_fee ?? null, order_days: product.order_days || null,
      time_slots: product.time_slots || null, service_location: product.service_location || null, duration_text: product.duration_text || null,
      vendor_name: product.vendor_name || null,
      // Needed at checkout: delivery is quoted from the sellers in the basket,
      // because one trip has to reach the furthest of them.
      vendor_id: product.vendor_id || null,
    }
    if (pkg) Object.assign(line, { package_id: pkg.id, package_name: pkg.name, name: `${product.name} — ${pkg.name}`, price: Number(pkg.price), normalValue: Number(pkg.normal_price || pkg.price) })
    if (offer) {
      Object.assign(line, {
        offer_id: offer.id, offer_name: offer.name, offer_type: offer.type,
        min_spend: offer.config?.minSpend != null ? Number(offer.config.minSpend) : null,
        remaining: offer.remaining,
      })
      if (offer.deal_price != null) Object.assign(line, { price: Number(offer.deal_price), units: offer.units || 1, normalValue: Number(offer.normal_value) })
    }
    return [...cur, line]
  })
  const setChoice = (key, name, value) => setItems((cur) => cur.map((x) => (x.key === key ? { ...x, choices: { ...(x.choices || {}), [name]: value } } : x)))
  const setQty = (key, qty) => setItems((cur) => (qty <= 0 ? cur.filter((x) => x.key !== key) : cur.map((x) => (x.key === key ? { ...x, qty } : x))))
  const clear = () => setItems([])
  // A seller may change how an item is sold after it went into the cart
  // (e.g. in stock -> order ahead): checkout brings those details up to date.
  const refreshInfo = (fresh) => setItems((cur) => cur.map((x) => {
    const p = fresh[x.id]
    if (!p) return x
    const next = { ...x, fulfilment: p.fulfilment || x.fulfilment, lead_time_days: p.lead_time_days ?? x.lead_time_days, salam_days: p.salam_days ?? null, salam_spec: p.salam_spec ?? null, wakala_fee: p.wakala_fee ?? null }
    return ['fulfilment', 'lead_time_days', 'salam_days', 'salam_spec', 'wakala_fee'].some((k) => next[k] !== x[k]) ? next : x
  }))
  const setRef = (code) => setAff(code)
  const setStoreRef = (slug) => { if (!(touch?.type === 'campaign' && touch.store === slug)) setTouch({ type: 'store', code: slug }) }
  const setCampaign = (code, store) => setTouch({ type: 'campaign', code, store: store || null })
  const setVendorRef = (code) => setTouch({ type: 'vendor_ref', code })
  const setInvite = (code) => setTouch({ type: 'invite', code })
  // A cart can remain open for weeks; expiry is checked again at checkout.
  const attribution = () => attributionFrom(aff, touch, storedChannel())
  const count = items.reduce((s, x) => s + x.qty * (x.units || 1), 0)
  const subtotal = items.reduce((s, x) => s + x.qty * x.price, 0)
  const savings = items.reduce((s, x) => s + x.qty * Math.max(0, (x.normalValue || x.price) - x.price), 0)
  const payload = () => items.map((x) => ({
    ...(x.offer_id ? { product_id: x.id, offer_id: x.offer_id, deals: x.qty } : { product_id: x.id, quantity: x.qty }),
    ...(x.package_id ? { package_id: x.package_id } : {}),
    ...(x.choices && Object.keys(x.choices).length ? { choices: x.choices } : {}),
    ...(x.note ? { note: x.note } : {}),
  }))
  const madeToOrder = items.filter((x) => x.fulfilment === 'made_to_order' || x.fulfilment === 'service')
  const needsAddress = items.some((x) => x.fulfilment !== 'service' || x.service_location === 'at_customer')
  const needsDelivery = items.some((x) => x.fulfilment !== 'service')
  return <Ctx.Provider value={{ items, add, setQty, clear, refreshInfo, count, subtotal, savings, payload, madeToOrder, needsAddress, needsDelivery, setChoice, ref, setRef, touch, setStoreRef, setCampaign, setInvite, setVendorRef, attribution }}>{children}</Ctx.Provider>
}

export const useCart = () => useContext(Ctx)
// The affiliate whose link brought this visitor (kept 30 days), or null.
export function useSentBy() {
  const c = useContext(Ctx)
  try { return c?.attribution?.()?.referral_code || null } catch { return null }
}
