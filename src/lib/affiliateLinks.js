// Affiliate links, kept short and readable:
//
//   zamarket.shop/moses                            the marketplace, with Moses's credit
//   zamarket.shop/r/moses/deep-fryer               a product or a car
//   zamarket.shop/r/moses/rasma-cakery-and-pastry  a shop
//   zamarket.shop/r/moses/home-lunch-at-work       a weekly lunch offer
//
// The last part is always the page's own name, so a customer never sees a
// random string. /r/<code>/<name> works out by itself whether the name is a
// product, a shop or a lunch offer (ref_target in the database). The older
// forms (/r/<code>/shop/<shop>, /r/<code>/lunch/<offer>, /car/<car>?r=<code>)
// keep working for links that were already shared.
//
// An approved affiliate never loses credit because they shared from the
// normal marketplace instead of their dashboard: every share button passes the
// signed-in affiliate's code through these helpers.

const CODE = /^[a-z0-9_-]{2,80}$/i
const baseOf = (origin) => String(origin || '').replace(/\/$/, '')
const isAffiliate = (role, code) => role === 'reseller' && CODE.test(String(code || ''))
const part = (s) => encodeURIComponent(String(s || '').trim())

// The affiliate's own link is only their name. /r/<code> still works for links
// already shared, and stays in front of a product, a shop or a lunch.
export function affiliateHome(origin, code) {
  const base = baseOf(origin)
  return base && CODE.test(String(code || '')) ? `${base}/${part(String(code).toLowerCase())}` : ''
}
const affiliateBase = (base, code) => `${base}/r/${part(String(code).toLowerCase())}`

// A product or a car. Cars get the same short /r/ link: their share preview
// is served for it too (netlify/edge-functions/seo.js).
export function productShareUrl(origin, product, role, code) {
  const base = baseOf(origin)
  const slug = product?.slug || product?.id
  if (!base || !slug) return ''
  if (isAffiliate(role, code)) return `${affiliateBase(base, code)}/${part(slug)}`
  return `${base}/p/${part(slug)}`
}

// A shop. Opens the shop itself, with the affiliate's credit.
export function storeShareUrl(origin, slug, role, code) {
  const base = baseOf(origin)
  if (!base) return ''
  if (isAffiliate(role, code)) return slug ? `${affiliateBase(base, code)}/${part(slug)}` : affiliateHome(base, code)
  return `${base}/${part(slug)}`
}

// A weekly lunch offer.
export function lunchShareUrl(origin, slug, role, code) {
  const base = baseOf(origin)
  if (!base || !slug) return ''
  if (isAffiliate(role, code)) return `${affiliateBase(base, code)}/${part(slug)}`
  return `${base}/lunch/${part(slug)}`
}
