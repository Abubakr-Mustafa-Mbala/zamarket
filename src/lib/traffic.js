import { supabase } from './supabase'
import { detectChannel, storedChannel } from './channel'
import { trackContact } from './analytics'
import { shopOrAffiliateName } from './pageNames'

// First-party, anonymous visit counting: which pages people open, which
// vehicles they look at, and what they tap (WhatsApp, call, enquiry, share).
// A visitor is a random id kept only in their own browser. No name, phone or
// IP address is sent. Failures are silent: counting must never break a page.

const KEY = 'zm-visitor'
let memoryId = ''

export function visitorId() {
  try {
    let v = localStorage.getItem(KEY)
    if (!v || v.length < 8) { v = randomId(); localStorage.setItem(KEY, v) }
    return v
  } catch {
    if (!memoryId) memoryId = randomId()
    return memoryId
  }
}

function randomId() {
  try { return crypto.randomUUID() } catch { return `v-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}` }
}

// Which website sent them, by host name only (google.com, facebook.com).
export function fromSite(referrer, ownHost) {
  try {
    const h = new URL(referrer).hostname.replace(/^www\./, '')
    return h && h !== String(ownHost || '').replace(/^www\./, '') ? h : ''
  } catch { return '' }
}

// Pages that belong to staff, sellers and affiliates are not counted.
export const PRIVATE_PATHS = /^\/(admin|vendor|reseller|ops|finance|delivery|marketing|account|login|auth|checkout)(\/|$)/

// An affiliate link (/r/<code>/...) only passes through on its way to the real
// page. It hands its code over here, and the first visit counted after it, the
// page the customer actually lands on, carries that code. One visit, with the
// affiliate's name on it, instead of two visits with none.
let arrivedRef = ''
export function arriveWithRef(code) {
  arrivedRef = String(code || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40)
}

// Short links that only forward to another page are not visits of their own.
export const PASS_THROUGH = /^\/(r|go|v)\/./

let firstSent = false
export function track(kind, { path = null, product = null, ref = null } = {}) {
  if (typeof window === 'undefined') return
  if (kind === 'whatsapp' || kind === 'call' || kind === 'enquiry') trackContact(kind, product)
  try {
    const search = window.location.search
    const channel = detectChannel(search, document.referrer) || storedChannel() || null
    const from = !firstSent ? fromSite(document.referrer, window.location.hostname) : ''
    firstSent = true
    const m = String(path || window.location.pathname || '').match(/^\/r\/([^/]+)/)
    let code = ref || (m ? decodeURIComponent(m[1]) : null)
    if (!code && kind === 'visit' && arrivedRef) { code = arrivedRef; arrivedRef = '' }
    supabase.rpc('track_event', {
      p_kind: kind, p_path: path, p_product: product, p_visitor: visitorId(),
      p_ref: code, p_channel: channel, p_from: from || null,
    }).then(() => {}, () => {})
  } catch { /* never break the page */ }
}

// zamarket.shop/<name> is a shop or an affiliate's link. The shop page counts
// it once it knows (sure), so an affiliate's link is never counted as a page.
export const trackVisit = (path, sure = false) => {
  if (!sure && shopOrAffiliateName(path)) return
  if (PRIVATE_PATHS.test(path) || PASS_THROUGH.test(path)) return
  track('visit', { path }); captureVia(path)
}

// A tracked link from one of our messages (?via=abc123): remembered for 30
// days in this browser, so an order days later is still traced to it.
const VIA_KEY = 'zm-via'
export const cleanVia = (v) => { const c = String(v || '').toLowerCase().replace(/[^a-z0-9]/g, ''); return c.length >= 6 && c.length <= 12 ? c : '' }
export function captureVia(path, search = typeof window !== 'undefined' ? window.location.search : '') {
  try {
    const code = cleanVia(new URLSearchParams(search).get('via'))
    if (!code) return ''
    try { localStorage.setItem(VIA_KEY, JSON.stringify({ code, at: Date.now() })) } catch { /* private mode */ }
    supabase.rpc('acq_touch', { p_code: code, p_visitor: visitorId(), p_path: path || null }).then(() => {}, () => {})
    return code
  } catch { return '' }
}
export function storedVia(now = Date.now()) {
  try {
    const v = JSON.parse(localStorage.getItem(VIA_KEY) || 'null')
    return v && cleanVia(v.code) && now - Number(v.at) < 30 * 864e5 ? cleanVia(v.code) : ''
  } catch { return '' }
}
// After an order: tell the server which visitor placed it (for attribution only).
export function orderTouch(orderNumber) {
  try {
    if (!orderNumber) return
    supabase.rpc('acq_order_touch', { p_order_number: Number(orderNumber), p_visitor: visitorId(), p_via: storedVia() || null }).then(() => {}, () => {})
  } catch { /* never break the page */ }
}
