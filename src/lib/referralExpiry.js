// Client-side guard only; server-side checkout must independently validate attribution.
export const ATTRIBUTION_WINDOW_MS = 30 * 24 * 60 * 60 * 1000
export function validAttributionTouch(touch, now = Date.now()) {
  if (!touch || typeof touch !== 'object') return false
  if (!['reseller', 'store', 'campaign', 'invite', 'vendor_ref'].includes(touch.type)) return false
  if (typeof touch.code !== 'string' || !touch.code.trim()) return false
  if (!Number.isFinite(touch.at) || touch.at > now) return false
  return now - touch.at < ATTRIBUTION_WINDOW_MS
}

// Who gets credit, worked out from two separate memories:
//  - aff:   the last affiliate link the visitor arrived through (/r/<code>...)
//  - touch: the last other link (a shop's own link, a /go/ campaign, a giveaway,
//           an invite, a seller's /v/ link)
// They are kept apart so that a later shop, campaign or giveaway link never
// wipes out the affiliate who brought the customer. Only another affiliate's
// link replaces an affiliate. The database then credits the affiliate first,
// and still records the shop or campaign for reporting.
export function attributionFrom(aff, touch, channel, now = Date.now()) {
  const a = validAttributionTouch(aff, now) && aff.type === 'reseller' ? aff : null
  const t = validAttributionTouch(touch, now) && touch.type !== 'reseller' ? touch : null
  const code = (x, type) => (x?.type === type ? x.code : null)
  return {
    referral_code: a ? a.code : null,
    store_ref: code(t, 'store'),
    campaign_code: code(t, 'campaign'),
    invite_code: code(t, 'invite'),
    vendor_ref: code(t, 'vendor_ref'),
    source: a ? `reseller:${a.code}`
      : t?.type === 'store' ? `vendor:${t.code}`
      : t?.type === 'campaign' ? `campaign:${t.code}`
      : t?.type === 'invite' ? `referral:${t.code}`
      : t?.type === 'vendor_ref' ? `vendor_ref:${t.code}`
      : 'organic',
    // Which platform they came from, separate from who gets the credit. An
    // affiliate link shared on WhatsApp is both a reseller sale and a
    // WhatsApp sale, and you want to be able to ask either question.
    channel: channel || 'marketplace',
  }
}
