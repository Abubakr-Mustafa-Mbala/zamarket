// Which platform a visitor actually arrived from.
//
// This is the one measurement a Zambian marketplace cannot buy off the shelf.
// Google Analytics works out a visitor's source from the referrer header, and
// WhatsApp — where most of this business will be done — sends no referrer at
// all. Facebook's in-app browser and a QR code scanned off a printed poster
// send nothing useful either. In GA4 all of that lands in one bucket called
// "Direct", which is another way of saying "we don't know".
//
// So we do not ask the browser where someone came from. We put it in the link
// ourselves: every poster, every status, every printed QR carries ?src=, we
// read it on arrival, keep it with the referral touch, and send it through to
// the order. The result is a sentence nobody can otherwise say honestly:
// "eleven completed orders came from WhatsApp statuses and two from TikTok."
//
// It costs nothing and it does not depend on a single outside service.

// A closed list. The tag ends up in a database column and on a dashboard, so
// an unknown or hostile value becomes 'other' rather than being stored.
export const CHANNELS = [
  'whatsapp',   // a one-to-one chat or a group
  'status',     // a WhatsApp status / story post
  'facebook',
  'instagram',
  'tiktok',
  'x',
  'linkedin',
  'qr',         // scanned off a printed poster, card or shop window
  'flyer',      // a printed handout with a short link
  'email',
  'sms',
  'search',     // tagged links we place ourselves; organic search is detected
  'googleads',  // a paid Google ad (Google adds gclid to the link by itself)
  'metaads',    // a paid Facebook or Instagram ad (src=metaads in the ad's link)
  'other',
]

export const CHANNEL_LABEL = {
  whatsapp: 'WhatsApp chat', status: 'WhatsApp status', facebook: 'Facebook',
  instagram: 'Instagram', tiktok: 'TikTok', x: 'X', linkedin: 'LinkedIn',
  qr: 'Scanned QR code', flyer: 'Printed flyer', email: 'Email', sms: 'SMS',
  search: 'Search', googleads: 'Google ad', metaads: 'Facebook/Instagram ad', other: 'Somewhere else', marketplace: 'Came straight here',
  organic: 'Found us directly',
}

export const cleanChannel = (value) => {
  const v = String(value || '').trim().toLowerCase()
  return CHANNELS.includes(v) ? v : ''
}

// Read the tag off a URL. `src` is ours; `utm_source` is accepted too, because
// anything pasted into an ad platform will come back with that name instead.
export function channelFromSearch(search) {
  const p = search instanceof URLSearchParams ? search : new URLSearchParams(search || '')
  return cleanChannel(p.get('src')) || fromShort(p.get('s')) || paidChannel(p) || cleanChannel(p.get('utm_source')) || ''
}

// The short tag ZaMarket puts on links it hands out (?s=st rather than
// ?src=status), so a shared link stays short and neat. The long ?src= form is
// still read everywhere, for links already shared and for ads.
export const SHORT_TAG = {
  whatsapp: 'wa', status: 'st', facebook: 'fb', instagram: 'ig', tiktok: 'tt', x: 'x',
  linkedin: 'li', qr: 'qr', flyer: 'fl', email: 'em', sms: 'sms', search: 'se',
  googleads: 'ga', metaads: 'ma', other: 'ot',
}
const FROM_SHORT = Object.fromEntries(Object.entries(SHORT_TAG).map(([k, v]) => [v, k]))
export function fromShort(value) {
  const v = String(value || '').trim().toLowerCase()
  return FROM_SHORT[v] || cleanChannel(v)
}

// A paid ad, told apart from a free post or a search result. Google adds
// gclid (or gbraid/wbraid on iPhones) to every ad click by itself; a Meta ad
// says so with utm_medium=paid (or cpc). fbclid alone is NOT an ad: Facebook
// adds it to ordinary shared links too.
export function paidChannel(p) {
  if (p.get('gclid') || p.get('gbraid') || p.get('wbraid')) return 'googleads'
  const medium = String(p.get('utm_medium') || '').toLowerCase()
  if (!/^(cpc|ppc|paid|paid_?social|paidsocial|ads?)$/.test(medium)) return ''
  const source = String(p.get('utm_source') || '').toLowerCase()
  if (/^(google|adwords)/.test(source)) return 'googleads'
  if (/^(facebook|fb|instagram|ig|meta)/.test(source)) return 'metaads'
  return ''
}

// A last resort when no tag is present: the referrer, where there is one.
// Never guesses — an unrecognised or missing referrer returns '' so the order
// is recorded as untagged rather than as a channel we invented.
export function channelFromReferrer(ref) {
  const r = String(ref || '').toLowerCase()
  if (!r) return ''
  if (/facebook\.|fb\.|fbclid/.test(r)) return 'facebook'
  if (/instagram\./.test(r)) return 'instagram'
  if (/tiktok\./.test(r)) return 'tiktok'
  if (/whatsapp\./.test(r)) return 'whatsapp'
  if (/linkedin\./.test(r)) return 'linkedin'
  if (/(^|\/\/)(x\.com|twitter\.com)/.test(r)) return 'x'
  if (/google\.|bing\.|duckduckgo\.|yahoo\./.test(r)) return 'search'
  return ''
}

// Where this visit came from, best information first. Returns '' when there
// is genuinely nothing to go on, and '' is an honest answer.
export function detectChannel(search, referrer) {
  return channelFromSearch(search) || channelFromReferrer(referrer)
}

// Add the short tag to a link we are about to hand someone to share. Existing
// query parameters are preserved and an existing tag is not overwritten.
export function tagLink(url, channel) {
  const ch = cleanChannel(channel)
  if (!url || !ch) return url
  const tag = SHORT_TAG[ch] || ch
  try {
    const u = new URL(url, typeof window !== 'undefined' ? window.location.origin : 'https://zamarket.shop')
    if (!u.searchParams.get('src') && !u.searchParams.get('s')) u.searchParams.set('s', tag)
    return u.toString()
  } catch {
    return url + (url.includes('?') ? '&' : '?') + `s=${encodeURIComponent(tag)}`
  }
}

// The channel is kept for the life of the referral touch, so a status post
// seen on Monday still gets the credit for Thursday's order. Stored separately
// from the touch itself: someone can arrive through an affiliate link on
// WhatsApp, and both facts matter.
const KEY = 'zm-channel'
const DAYS = 30

export function rememberChannel(channel) {
  const ch = cleanChannel(channel)
  if (!ch || typeof localStorage === 'undefined') return
  try { localStorage.setItem(KEY, JSON.stringify({ ch, at: Date.now() })) } catch { /* private mode */ }
}

export function storedChannel() {
  if (typeof localStorage === 'undefined') return ''
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null')
    if (!v || !cleanChannel(v.ch)) return ''
    if (Date.now() - Number(v.at || 0) > DAYS * 86400000) return ''
    return v.ch
  } catch { return '' }
}
