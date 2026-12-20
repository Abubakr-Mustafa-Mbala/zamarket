import { PUBLIC_SUPABASE_URL, PUBLIC_SUPABASE_ANON_KEY } from '../edge-env.js'
import { vehicleOf, vehicleTitle, standoutFeatures, priceNote, km } from '../../src/lib/vehicle.js'
// Crawlable metadata and initial, truthful page content for JS and non-JS clients.
// Never publish privileged data or replace search output with unrelated keywords.
const SITE = 'https://zamarket.shop'
const SHOP = 'ZaMarket'

const esc = value => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;').replace(/\s+/g, ' ').trim()
const clip = (s, n = 155) => {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t
}
const money = v => `K${Number(v).toLocaleString('en-ZM', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// Include every public route here so informational pages don't get mistaken for
// unknown vendors (and incorrectly tagged noindex).
const RESERVED = new Set([
  'p', 'search', 'sellers', 'store', 'cart', 'checkout', 'order', 'rate', 'review',
  'login', 'reset-password', 'recover', 'account', 'apply', 'affiliates', 'join', 'grow', 'blog', 'admin', 'sell', 'vendor', 'go', 'r', 'v',
  'free', 'invite', 'saved', 'categories', 'about', 'how-it-works', 'protection',
  'giveaways', 'motors', 'lunch', 'find', 'cars', 'buy', 'questions', 'agreement',
  'assets', 'favicon.ico', 'robots.txt', 'sitemap.xml',
])
const PRIVATE = new Set(['admin', 'sell', 'vendor', 'cart', 'checkout', 'account', 'login', 'reset-password', 'recover', 'order', 'rate', 'invite', 'go', 'r', 'v', 'review', 'saved', 'agreement'])

// What the last database lookup said, for the zm-preview tag (no secrets).
let lastLookup = 'none'
async function getOne(path, base, key) {
  try {
    const response = await fetch(`${base}/rest/v1/${path}`, {
      // Newer Supabase keys (sb_publishable_…) are not JWTs and are refused
      // when sent as a Bearer token; the apikey header alone works for both.
      headers: /^eyJ/.test(key) ? { apikey: key, authorization: `Bearer ${key}` } : { apikey: key },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) { lastLookup = `http ${response.status}`; return { ok: false, item: null } }
    lastLookup = 'ok'
    const data = await response.json()
    return { ok: true, item: Array.isArray(data) ? data[0] || null : data }
  } catch (e) { lastLookup = `error ${String(e?.name || e).slice(0, 40)}`; return { ok: false, item: null } }
}

// Schema.org has named types for the trades most of our sellers are in, and a
// named type gives Google more to work with than a generic shop when someone
// searches for "someone who bakes in Lusaka". Only mapped where the category
// makes the trade unambiguous; anything else stays a Store, because claiming
// a business is a bakery when it is not is worse than saying nothing.
const BUSINESS_TYPES = [
  [/bakery|cake|pastry|bread|confection/i, 'Bakery'],
  [/restaurant|takeaway|kitchen|caterer|catering|food/i, 'FoodEstablishment'],
  [/salon|hair|nail|beauty|spa|barber|braid/i, 'HealthAndBeautyBusiness'],
  [/cloth|fashion|tailor|boutique|apparel|wear/i, 'ClothingStore'],
  [/shoe|footwear/i, 'ShoeStore'],
  [/phone|electronic|computer|laptop|gadget/i, 'ElectronicsStore'],
  [/furniture/i, 'FurnitureStore'],
  [/home|decor|interior|household/i, 'HomeGoodsStore'],
  [/garden|nursery|plant/i, 'GardenStore'],
  [/car|motor|vehicle|auto.?repair|mechanic/i, 'AutoRepair'],
  [/florist|flower/i, 'Florist'],
  [/jewel/i, 'JewelryStore'],
  [/driving school|driving lesson/i, 'DrivingSchool'],
  [/school|tuition|college|training|course/i, 'EducationalOrganization'],
  [/photograph|photo studio/i, 'PhotographAction'],
]
const businessType = category => {
  const c = String(category || '')
  for (const [match, type] of BUSINESS_TYPES) if (match.test(c)) return type
  return 'Store'
}

// Sellers type their hours as free text — "Mon-Fri: 8am - 6pm" — which cannot
// be turned into schema.org's strict format without guessing, and a guessed
// opening time sends a customer to a closed door. So the hours are not put in
// the structured data at all; they go into the page text below instead, where
// they are just as findable and cannot be misread as a machine-readable fact.
const hoursText = value => (Array.isArray(value) ? value : [])
  .filter(x => x && x.label && x.hours)
  .map(x => `${String(x.label).trim()}: ${String(x.hours).trim()}`)
  .slice(0, 7)

const paragraph = t => `<p>${esc(clip(t, 4500))}</p>`
const fallback = (heading, description, link = '') => `<main class="seo-fallback"><h1>${esc(heading)}</h1>${paragraph(description)}${link ? `<p><a href="${esc(link)}">View the full page</a></p>` : ''}</main>`

// An information page in the first HTML: its heading, its own words, and where to go next.
const infoPage = (heading, paras, links = []) => `<main class="seo-fallback"><h1>${esc(heading)}</h1>${paras.map(paragraph).join('')}${linksHtml(links, 'More on ZaMarket')}</main>`
const MAIN_LINKS = [{ url: '/', label: 'Shop on ZaMarket' }, { url: '/motors', label: 'Cars for sale (ZaMarket Motors)' }, { url: '/lunch', label: 'Lunch delivered to your workplace' }, { url: '/sellers', label: 'Local sellers in Lusaka' }, { url: '/how-it-works', label: 'How buying on ZaMarket works' }, { url: '/protection', label: 'Buyer protection' }, { url: '/about', label: 'About ZaMarket' }]
const linksBut = (path) => MAIN_LINKS.filter((l) => l.url !== path)

// The title Google shows is about 60 characters: the first candidate that fits,
// else the shortest one cut at a word. Shares keep the full title with the price.
export function fitTitle(cands, max = 60) {
  const list = cands.filter(Boolean).map((t) => String(t).replace(/\s+/g, ' ').trim())
  const fit = list.find((t) => t.length <= max)
  if (fit) return fit
  const last = list[list.length - 1] || ''
  return last.slice(0, max).replace(/\s+\S*$/, '').replace(/[\s—,|-]+$/, '')
}

// Internal links in the first HTML: where a page belongs and what is next to it.
export function linksHtml(links, title = 'Related on ZaMarket') {
  const list = (Array.isArray(links) ? links : []).filter((l) => l && typeof l.url === 'string' && l.url.startsWith('/') && l.label)
  if (!list.length) return ''
  return `<nav aria-label="${esc(title)}"><h2>${esc(title)}</h2><ul>${list.map((l) => `<li><a href="${esc(SITE + l.url)}">${esc(l.label)}</a></li>`).join('')}</ul></nav>`
}
async function rpcLinks(base, key, fn, slug) {
  if (!base || !key) return []
  return fetch(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: JSON.stringify({ p_slug: slug }), signal: AbortSignal.timeout(1500) })
    .then((r) => (r.ok ? r.json() : []), () => [])
}
// The current link of a product whose link was changed (old links keep working).
async function movedSlug(base, key, slug, fn = 'product_slug_target') {
  if (!base || !key || !slug) return null
  const to = await fetch(`${base}/rest/v1/rpc/${fn}`, { method: 'POST', headers: /^eyJ/.test(key) ? { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' } : { apikey: key, 'content-type': 'application/json' }, body: JSON.stringify({ p_slug: slug }), signal: AbortSignal.timeout(1500) })
    .then((r) => (r.ok ? r.json() : null), () => null)
  return typeof to === 'string' && to && to !== slug ? to : null
}
const movedTo = (path, search) => new Response(null, { status: 301, headers: { location: `${SITE}${path}${search || ''}`, 'cache-control': 'public, max-age=300' } })
const withLinks = (html, links, title) => { const nav = linksHtml(links, title); return nav ? html.replace('</main>', `${nav}</main>`) : html }

// schema.org availability from the product's actual state. Returns undefined
// when it cannot be known, so nothing is claimed rather than guessed.
export function availabilityOf(p) {
  if (!p) return undefined
  if (p.fulfilment === 'service') return undefined
  if (p.fulfilment === 'made_to_order') return 'https://schema.org/MadeToOrder'
  if (p.status === 'out_of_stock') return 'https://schema.org/OutOfStock'
  const stock = Number(p.stock_available)
  if (Number.isFinite(stock)) return stock > 0 ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock'
  return undefined
}

// A vehicle page as Google wants it: a title people search for ("2017 Toyota
// Hilux for sale in Lusaka"), a description with the facts and standout
// features from the listing, and Car structured data. Only what the seller
// recorded is used.
export function vehicleSeo(p, url) {
  const v = vehicleOf(p)
  const name = vehicleTitle(v, p.name)
  const where = v.location ? ` in ${v.location}` : ' in Zambia'
  const price = Number(p.price) > 0 ? money(p.price).replace(/\.00$/, '') : ''
  const sold = p.status === 'out_of_stock'
  const facts = [v.mileage_km && km(v.mileage_km), v.transmission && v.transmission.toLowerCase(), v.fuel && v.fuel.toLowerCase(), v.engine, v.drive].filter(Boolean)
  const feats = standoutFeatures(v, 3)
  const note = priceNote(v)
  const description = [
    `${sold ? 'Sold: ' : ''}${name}${where}${price ? `, ${price}${note ? ` (${note.toLowerCase()})` : ''}` : ''}.`,
    facts.length ? `${facts.join(', ')}.` : '',
    feats.length ? `Features ${feats.join(', ')}.` : '',
    'Photos, full details and enquiries on ZaMarket Motors.',
  ].filter(Boolean).join(' ')
  const images = (p.images || []).filter(x => typeof x === 'string' && /^https:\/\//i.test(x))
  const schema = {
    '@context': 'https://schema.org', '@type': ['Product', 'Car'], name, url,
    description: clip(p.description || description, 300),
    image: images,
    brand: v.make ? { '@type': 'Brand', name: v.make } : undefined,
    model: v.model || undefined,
    vehicleModelDate: v.year ? String(v.year) : undefined,
    mileageFromOdometer: v.mileage_km ? { '@type': 'QuantitativeValue', value: Number(v.mileage_km), unitCode: 'KMT' } : undefined,
    vehicleTransmission: v.transmission || undefined,
    fuelType: v.fuel || undefined,
    bodyType: v.body || undefined,
    color: v.colour || undefined,
    vehicleEngine: v.engine ? { '@type': 'EngineSpecification', name: v.engine } : undefined,
    driveWheelConfiguration: v.drive || undefined,
    seatingCapacity: Number(v.seats) > 0 ? Number(v.seats) : undefined,
    itemCondition: /^new$/i.test(v.condition || '') ? 'https://schema.org/NewCondition' : 'https://schema.org/UsedCondition',
    offers: Number(p.price) > 0 ? {
      '@type': 'Offer', url, price: Number(p.price), priceCurrency: 'ZMW',
      availability: sold ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
      seller: { '@type': 'Organization', name: p.vendor_name || SHOP },
    } : undefined,
  }
  const short = [v.year, v.make, v.model].filter(Boolean).join(' ') || name
  const lead = sold ? 'Sold: ' : ''
  return {
    heading: `${name} for sale${where}`,
    title: `${lead}${name} for sale${where}${price ? `, ${price}` : ''} | ZaMarket Motors`,
    searchTitle: fitTitle([
      `${lead}${name} for sale${where}${price ? `, ${price}` : ''} | ZaMarket`,
      `${lead}${name} for sale${where} | ZaMarket`,
      `${lead}${short} for sale${where}${price ? `, ${price}` : ''} | ZaMarket`,
      `${lead}${short} for sale${where} | ZaMarket`,
      `${lead}${short} | ZaMarket`,
    ]),
    description,
    schema,
  }
}

export default async function handler(request, context) {
  const response = await context.next()
  if (!(response.headers.get('content-type') || '').includes('text/html')) return response

  lastLookup = 'none'
  const current = new URL(request.url)
  const parts = current.pathname.split('/').filter(Boolean)
  const env = (k) => { try { return Deno.env.get(k) } catch { return '' } }
  const base = env('VITE_SUPABASE_URL') || env('SUPABASE_URL') || PUBLIC_SUPABASE_URL
  const key = env('VITE_SUPABASE_ANON_KEY') || env('SUPABASE_ANON_KEY') || PUBLIC_SUPABASE_ANON_KEY
  let canonical = SITE + (current.pathname === '/' ? '/' : current.pathname.replace(/\/$/, ''))
  let title = `${SHOP} | Shop online in Lusaka, Zambia`
  let shareTitle = ''
  let description = 'Browse products from local sellers in Lusaka, Zambia. Compare prices and order phones, fashion, home essentials, food and more on ZaMarket.'
  let image = `${SITE}/social.png?v=2`
  let robots = parts.length && (PRIVATE.has(parts[0]) || parts[0] === 'search') ? 'noindex,follow' : 'index,follow'
  let schema = null
  let initialContent = ''

  if (!parts.length) {
    schema = {
      '@context': 'https://schema.org', '@type': 'OnlineStore', name: SHOP,
      url: `${SITE}/`, description, areaServed: { '@type': 'City', name: 'Lusaka' },
    }
    initialContent = fallback('Shop products from local sellers in Lusaka', description, `${SITE}/sellers`)
  } else if (parts[0] === 'blog') {
    if (parts.length === 1) {
      title = `ZaMarket Journal: local stories, guides and discoveries | ${SHOP}`
      description = 'Buying guides, stories about Lusaka sellers and what is new on ZaMarket.'
      canonical = `${SITE}/blog`
      initialContent = fallback('Stories, guides and discoveries worth exploring', description, `${SITE}/blog`)
    } else if (parts.length === 2 && base && key) {
      const result = await getOne(`public_posts?slug=eq.${encodeURIComponent(parts[1])}&select=slug,title,excerpt,body,cover_url,meta_title,meta_description,author,published_at`, base, key)
      if (result.ok && !result.item) robots = 'noindex,follow'
      if (result.item) {
        const post = result.item
        canonical = `${SITE}/blog/${encodeURIComponent(post.slug)}`
        title = post.meta_title || `${post.title} | ${SHOP}`
        description = clip(post.meta_description || post.excerpt || post.body, 155)
        if (typeof post.cover_url === 'string' && /^https:\/\//i.test(post.cover_url)) image = post.cover_url
        schema = {
          '@context': 'https://schema.org', '@type': 'Article', headline: post.title,
          description, mainEntityOfPage: canonical,
          author: { '@type': 'Organization', name: post.author || SHOP },
          publisher: { '@type': 'Organization', name: SHOP },
          datePublished: post.published_at || undefined,
          image: image !== `${SITE}/social.png?v=2` ? image : undefined,
        }
        // Initial HTML is visible to all visitors, not just crawlers. React
        // replaces this fallback when JS starts; content stays consistent.
        const plainBody = String(post.body || '').replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
          .replace(/\[video\]\([^)]+\)/gi, 'Video included in the article.')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replace(/[#*`>]/g, '').replace(/\n+/g, ' ')
        initialContent = withLinks(fallback(post.title, plainBody || post.excerpt || '', canonical), await rpcLinks(base, key, 'article_links', post.slug), 'Shop what this article is about')
      }
    }
  } else if (parts[0] === 'questions') {
    if (parts.length === 1) {
      title = `Questions and answers | ${SHOP}`
      description = 'Real questions from people shopping on ZaMarket in Lusaka, answered by our team: delivery, payment, cars, food, selling and more.'
      canonical = `${SITE}/questions`
      initialContent = fallback('Questions and answers', description, `${SITE}/questions`)
    } else if (parts.length === 2 && base && key) {
      const result = await getOne(`public_questions?slug=eq.${encodeURIComponent(parts[1])}&select=slug,question,answer,topic,published_at,asked_at,video_url`, base, key)
      if (result.ok && !result.item) robots = 'noindex,follow'
      if (result.item) {
        const qa = result.item
        canonical = `${SITE}/questions/${encodeURIComponent(qa.slug)}`
        title = fitTitle([`${qa.question} | ${SHOP}`, `${clip(qa.question, 60)} | ${SHOP}`])
        description = clip(qa.answer, 155)
        // One question with one accepted answer from the business.
        schema = {
          '@context': 'https://schema.org', '@type': 'QAPage',
          mainEntity: {
            '@type': 'Question', name: qa.question, text: qa.question, answerCount: 1,
            dateCreated: qa.asked_at || undefined, author: { '@type': 'Person', name: 'A ZaMarket shopper' },
            acceptedAnswer: {
              '@type': 'Answer', text: qa.answer, url: canonical, dateCreated: qa.published_at || undefined,
              author: { '@type': 'Organization', name: SHOP, url: SITE },
            },
          },
        }
        initialContent = fallback(qa.question, qa.answer, canonical)
      }
    }
  } else if (parts[0] === 'r' && parts.length === 3 && base && key) {
    // WhatsApp/Facebook preview robots do not execute React redirects. Give
    // affiliate URLs the same actual product picture and description as the
    // public product, while leaving the URL intact so clicks retain credit.
    const slug = parts[2]
    const { ok: found, item: p } = await getOne(`public_products?slug=eq.${encodeURIComponent(slug)}&select=name,description,price,images,slug,vendor_name,offering_type,page`, base, key)
    if (found && !p) { const to = await movedSlug(base, key, slug); if (to) return movedTo(`/r/${encodeURIComponent(parts[1])}/${encodeURIComponent(to)}`, current.search) }
    // Short affiliate links also name a shop or a lunch offer the same way
    // (/r/<code>/<name>). Give those their own preview as well.
    if (found && !p) {
      const { item: d } = await getOne(`meal_deals?slug=eq.${encodeURIComponent(slug)}&status=eq.published&select=title,tagline,cover_url,slug,cutoff_hour`, base, key)
      if (d) {
        title = `${d.title} | ${SHOP}`
        description = clip(`${d.tagline || 'Homemade lunch delivered to your workplace.'} Order by ${d.cutoff_hour ?? 18}:00 the day before. Try one lunch first.`)
        if (typeof d.cover_url === 'string' && /^https:\/\//i.test(d.cover_url)) image = d.cover_url
        canonical = `${SITE}/lunch/${encodeURIComponent(d.slug)}`
        initialContent = fallback(d.title, description, canonical)
      } else {
        const { item: v } = await getOne(`public_vendors?slug=eq.${encodeURIComponent(slug)}&select=business_name,description,tagline,town,slug,logo_url,cover_url`, base, key)
        if (v) {
          title = `${v.business_name}${v.town ? `, ${v.town}` : ''} | ${SHOP}`
          description = clip(v.tagline || v.description || `Shop ${v.business_name} on ZaMarket.`)
          const pic = [v.cover_url, v.logo_url].find((x) => typeof x === 'string' && /^https:\/\//i.test(x))
          if (pic) image = pic
          canonical = `${SITE}/${encodeURIComponent(v.slug)}`
          initialContent = fallback(v.business_name, description, canonical)
        }
      }
    }
    if (p) {
      shareTitle = `${p.name}${Number.isFinite(Number(p.price)) ? `, ${money(p.price)}` : ''} | ${SHOP}`
      title = fitTitle([shareTitle, `${p.name} | ${SHOP}`])
      description = clip(p.description || `View ${p.name} on ZaMarket from ${p.vendor_name || 'a local seller'}.`)
      // An affiliate's car link gets the same car preview as the car page.
      if (p.offering_type === 'vehicle') { const car = vehicleSeo(p, `${SITE}/p/${p.slug}`); shareTitle = car.title; title = p.page?.seo?.title || car.searchTitle; description = clip(p.page?.seo?.description || car.description) } else if (p.page?.seo) { title = p.page.seo.title || title; description = clip(p.page.seo.description || description) }
      const first = (p.images || []).find(x => typeof x === 'string' && /^https:\/\//i.test(x))
      if (first) image = first
      canonical = `${SITE}/p/${encodeURIComponent(slug)}`
      initialContent = fallback(p.name, description, `${SITE}/r/${encodeURIComponent(parts[1])}/${encodeURIComponent(slug)}`)
    }
  } else if ((parts[0] === 'lunch' && parts.length === 2) || (parts[0] === 'r' && parts.length === 4 && parts[2] === 'lunch')) {
    // A lunch plan, shared directly or with an affiliate's link: the real dish
    // photo, title and tagline in the WhatsApp/Facebook preview.
    const slug = parts[0] === 'lunch' ? parts[1] : parts[3]
    if (base && key) {
      const { item: d, ok } = await getOne(`meal_deals?slug=eq.${encodeURIComponent(slug)}&status=eq.published&select=title,tagline,cover_url,slug,cutoff_hour,delivery_windows`, base, key)
      if (ok && !d) {
        const to = await movedSlug(base, key, slug, 'meal_deal_slug_target')
        if (to) return movedTo(parts[0] === 'lunch' ? `/lunch/${encodeURIComponent(to)}` : `/r/${encodeURIComponent(parts[1])}/lunch/${encodeURIComponent(to)}`, current.search)
      }
      if (d) {
        title = `${d.title} | ${SHOP}`
        description = clip(`${d.tagline || 'Homemade lunch delivered to your workplace.'} Order by ${d.cutoff_hour ?? 18}:00 the day before. Try one lunch first.`)
        if (typeof d.cover_url === 'string' && /^https:\/\//i.test(d.cover_url)) image = d.cover_url
        canonical = `${SITE}/lunch/${encodeURIComponent(d.slug)}`
        initialContent = fallback(d.title, description, canonical)
      }
    }
  } else if (parts[0] === 'lunch') {
    title = `Homemade lunch delivered to your workplace | ${SHOP}`
    description = 'Order homemade lunches a day ahead and get them delivered to your office in Lusaka. Try one lunch first.'
    canonical = `${SITE}/lunch`
    const plans = base && key ? await fetch(`${base}/rest/v1/meal_deals?status=eq.published&select=title,slug,tagline&order=created_at.desc&limit=20`, { headers: { apikey: key }, signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : []), () => []) : []
    const planLinks = (Array.isArray(plans) ? plans : []).filter((d) => d && d.slug).map((d) => ({ url: `/lunch/${d.slug}`, label: d.tagline ? `${d.title}: ${d.tagline}` : d.title }))
    initialContent = `<main class="seo-fallback"><h1>Homemade lunch delivered to your workplace in Lusaka</h1>${paragraph(description)}${paragraph('Each lunch plan shows the week\'s menu, the dish for each day, and the price. Choose the days you want, order by the cut-off time the day before, and the lunch is brought to your office or home. A real person calls to confirm every order before any money moves.')}${linksHtml(planLinks, 'Lunch plans this week')}${linksHtml(linksBut('/lunch'), 'More on ZaMarket')}</main>`
  } else if ((parts[0] === 'cars' || parts[0] === 'buy') && parts[1]) {
    // A landing page: its live listings in the first HTML, so search engines read them without the app
    const lookup = await fetch(`${base}/rest/v1/rpc/landing_page`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: JSON.stringify({ p_slug: parts[1] }), signal: AbortSignal.timeout(2500) }).catch(() => null)
    const lp = lookup && lookup.ok ? await lookup.json().catch(() => null) : null
    if (lookup && lookup.ok && !lp) robots = 'noindex,follow'
    if (lp) {
      const kindPath = lp.kind === 'cars' ? 'cars' : 'buy'
      title = lp.title
      description = lp.description
      canonical = `${SITE}/${kindPath}/${lp.slug}`
      const items = lp.items || []
      if (lookup.ok && !items.length) robots = 'noindex,follow'   // nothing to show: kept out until listings come back
      const list = items.map((x) => `<li><a href="${esc(`${SITE}/p/${x.slug}`)}">${esc(x.name)}</a> · ${esc(money(x.price))}</li>`).join('')
      const related = (lp.related || []).map((r) => `<li><a href="${esc(`${SITE}/${kindPath}/${r.slug}`)}">${esc(r.h1)}</a></li>`).join('')
      initialContent = `<main class="seo-fallback"><h1>${esc(lp.h1)}</h1>${lp.intro ? paragraph(lp.intro) : ''}${list ? `<ul>${list}</ul>` : '<p>Nothing that fits is listed right now. Tell us what you want: <a href="' + SITE + '/find/car">Find my car</a>.</p>'}${related ? `<h2>Also on ZaMarket</h2><ul>${related}</ul>` : ''}</main>`
      schema = [
        { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
          { '@type': 'ListItem', position: 1, name: SHOP, item: `${SITE}/` },
          { '@type': 'ListItem', position: 2, name: lp.kind === 'cars' ? 'Motors' : 'Shop', item: lp.kind === 'cars' ? `${SITE}/motors` : `${SITE}/categories` },
          { '@type': 'ListItem', position: 3, name: lp.h1, item: canonical }] },
        ...(items.length ? [{ '@context': 'https://schema.org', '@type': 'ItemList', name: lp.h1, numberOfItems: items.length,
          itemListElement: items.slice(0, 30).map((x, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE}/p/${x.slug}`, name: x.name })) }] : []),
      ]
    }
  } else if (parts[0] === 'motors') {
    title = `Cars and vehicles for sale in Zambia | ZaMarket Motors`
    description = 'Explore real car listings from sellers across Zambia, compare photographs and specifications, and enquire about a vehicle on ZaMarket Motors.'
    canonical = `${SITE}/motors`
    const cars = await fetch(`${base}/rest/v1/public_products?offering_type=eq.vehicle&status=eq.published&select=name,slug,price&order=created_at.desc&limit=60`, { headers: { apikey: key }, signal: AbortSignal.timeout(2500) }).then((r) => (r.ok ? r.json() : []), () => [])
    const pages = await fetch(`${base}/rest/v1/rpc/landing_pages_live`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : []), () => [])
    const carList = (Array.isArray(cars) ? cars : []).map((x) => `<li><a href="${esc(`${SITE}/p/${x.slug}`)}">${esc(x.name)}</a> · ${esc(money(x.price))}</li>`).join('')
    const pageList = (Array.isArray(pages) ? pages : []).filter((x) => x.kind === 'cars').map((x) => `<li><a href="${esc(`${SITE}/cars/${x.slug}`)}">${esc(x.h1)}</a></li>`).join('')
    initialContent = `<main class="seo-fallback"><h1>ZaMarket Motors</h1>${paragraph(description)}${carList ? `<ul>${carList}</ul>` : ''}${pageList ? `<h2>Browse</h2><ul>${pageList}</ul>` : ''}<p><a href="${SITE}/find/car">Find my car</a></p></main>`
  } else if (parts[0] === 'find') {
    if (parts[1] === 'stop') { /* the stop link: kept out by robots.txt */ } else if (parts[1] === 'product') {
      title = `Can't find it? Tell us what you want | ${SHOP}`
      description = 'Looking for something in Zambia that is not on ZaMarket yet? Tell us what you want and your budget. See what matches now, and we tell you when it comes in.'
      canonical = `${SITE}/find/product`
      initialContent = fallback('Find my product', description, canonical)
    } else {
      title = `Find my car: tell us the car you want in Zambia | ZaMarket Motors`
      description = 'Looking for a car in Zambia? Tell us the make, model and budget. See what matches now, and we tell you the moment a matching car is listed on ZaMarket Motors.'
      canonical = `${SITE}/find/car`
      initialContent = fallback('Find my car', description, canonical)
    }
  } else if (parts[0] === 'search') {
    canonical = `${SITE}/search`
  } else if (parts[0] === 'sellers') {
    title = `Local sellers and shops in Lusaka | ${SHOP}`
    description = 'Find and compare local shops and sellers on ZaMarket in Lusaka, Zambia. See what each business sells, where it works from, and what buyers said.'
    const shops = base && key ? await fetch(`${base}/rest/v1/public_vendors?select=business_name,slug,category,town&order=business_name&limit=80`, { headers: { apikey: key }, signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : []), () => []) : []
    const shopLinks = (Array.isArray(shops) ? shops : []).filter((v) => v && v.slug).map((v) => ({ url: `/${v.slug}`, label: [v.business_name, v.category, v.town].filter(Boolean).join(' · ') }))
    initialContent = `<main class="seo-fallback"><h1>Explore local sellers in Lusaka</h1>${paragraph(description)}${paragraph('Every seller is reviewed before they can list. Each shop page says what ZaMarket knows about that business, how long it has sold here, and reviews from people who actually bought.')}${linksHtml(shopLinks, 'Sellers on ZaMarket')}${linksHtml(linksBut('/sellers'), 'More on ZaMarket')}</main>`
  } else if (parts[0] === 'affiliates') {
    title = 'Become a ZaMarket Affiliate in Zambia | Apply & Learn'
    description = 'Join the ZaMarket affiliate programme in Zambia. Learn to promote products and earn commission on qualifying completed sales. No salary or guaranteed earnings.'
    canonical = `${SITE}/affiliates`
    initialContent = fallback('Become a ZaMarket Affiliate in Zambia', description, `${SITE}/affiliates`)
  } else if (parts[0] === 'apply' && parts[1] === 'vendor') {
    title = `Sell your products on ZaMarket | Join as a vendor`
    description = 'Apply to sell through ZaMarket, a local online marketplace connecting businesses and shoppers in Zambia.'
    initialContent = fallback('Become a ZaMarket vendor', description, `${SITE}/apply/vendor`)
  } else if (parts[0] === 'apply' && parts[1] === 'reseller') {
    title = `Earn by promoting ZaMarket products | Become an affiliate`
    description = 'Learn how to apply as a ZaMarket affiliate and promote local products to potential customers in Zambia.'
    initialContent = fallback('Apply as a ZaMarket affiliate', description, `${SITE}/apply/reseller`)
  } else if (parts[0] === 'how-it-works') {
    title = `How buying on ZaMarket works | ${SHOP}`
    description = 'How an order works on ZaMarket: you order, we call to confirm, we collect from the seller and deliver, and you rate it afterwards.'
    canonical = `${SITE}/how-it-works`
    initialContent = infoPage('How ZaMarket works: buying safely online in Lusaka', [
      'Buying online in Zambia usually means paying a stranger first and hoping. This is what we do instead.',
      'Browse products, services, courses and local businesses. Prices are shown in full, with delivery stated before you order. Every shop page says exactly what ZaMarket knows about that business and what it does not.',
      'When you order, no money moves yet. You give a name, a phone number and where to deliver. A real person confirms what you ordered, the total and the delivery, before you pay anything.',
      'We collect from the seller and bring it to you. After delivery you can rate the order. Reviews only come from completed orders, so nobody can invent them.',
    ], linksBut('/how-it-works'))
  } else if (parts[0] === 'about') {
    title = `About ZaMarket: local marketplace in Zambia`
    description = 'ZaMarket is a Lusaka marketplace. Here is who runs it, how to contact a real person, and what we promise buyers and sellers.'
    canonical = `${SITE}/about`
    initialContent = infoPage('About ZaMarket', [
      'ZaMarket is a Lusaka marketplace. We started it because buying online here usually means paying a stranger first and hoping. That is the part we removed.',
      'You order online and we call you to agree the price and the delivery before any money moves. If what arrives is not what was described, tell us and we will put it right.',
      'For sellers, listing costs nothing. We earn a share only when something sells, and the seller is paid after the customer has received it.',
      'Your phone and address are used to deliver your order, and for nothing else. We do not sell anyone\'s details to anybody.',
    ], linksBut('/about'))
  } else if (parts[0] === 'grow') {
    title = `Sell on ZaMarket in Lusaka: no joining or monthly fee`
    description = 'Sell your products on ZaMarket. No joining fee and no monthly fee: ZaMarket earns only when something sells. We make videos from your photos and deliver to customers in Lusaka.'
    canonical = `${SITE}/grow`
    initialContent = infoPage('Grow your business with ZaMarket', [
      'There is no joining fee and no monthly fee. ZaMarket earns only from sales that actually happen. You set the amount you receive for each item, and you get it in full, every time.',
      'We make short vertical videos and posters from your own photos, for TikTok, Instagram, Facebook and WhatsApp Status. Your products are shown on ZaMarket\'s pages and shared by our affiliates.',
      'ZaMarket collects the order from you and delivers it to the customer in Lusaka. You prepare it; we do the rest. Every seller is reviewed first, so customers can trust everyone on ZaMarket.',
    ], [{ url: '/apply/vendor', label: 'Apply to sell on ZaMarket' }, { url: '/affiliates', label: 'Become a ZaMarket affiliate' }, ...linksBut('/grow')])
  } else if (parts[0] === 'categories') {
    title = `Shop product categories in Lusaka | ${SHOP}`
    canonical = `${SITE}/categories`
    const live = await fetch(`${base}/rest/v1/rpc/landing_pages_live`, { method: 'POST', headers: { apikey: key, 'content-type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : []), () => [])
    initialContent = withLinks(fallback('Shop by category', description, canonical), (Array.isArray(live) ? live : []).map((x) => ({ url: `/${x.kind === 'cars' ? 'cars' : 'buy'}/${x.slug}`, label: x.h1 })), 'Browse')
  } else if (parts[0] === 'protection') {
    title = `Customer protection and buying safely | ${SHOP}`
    description = 'ZaMarket keeps the record of every order. Here is exactly what is covered if an order goes wrong, what is not, and how we resolve it.'
    canonical = `${SITE}/protection`
    initialContent = infoPage('What happens if something goes wrong: ZaMarket buyer protection', [
      'Most places tell you to contact the seller and disappear. We keep the record of every order, so you come to us.',
      'This covers orders placed and paid through ZaMarket: what arrived is materially different from what the page described, the seller cancelled after you had already paid, or you were charged more than the total we confirmed with you on the phone. We will repair, replace, or refund, depending on what happened.',
      'We can only stand behind orders that went through us. This is the main reason to order here rather than by direct message.',
      'To raise a problem, call or WhatsApp with your order number. It is on your receipt, under the QR code.',
    ], linksBut('/protection'))
  } else if (parts[0] === 'giveaways') {
    // Entry is free and no purchase is required, so the copy must not imply
    // that buying improves anyone's chances.
    title = `Giveaways | ${SHOP}`
    description = 'Free-to-enter giveaways from local sellers on ZaMarket. No purchase necessary. Winners are drawn at random and announced publicly.'
    canonical = parts.length === 2 ? `${SITE}/giveaways/${parts[1]}` : `${SITE}/giveaways`
    if (parts.length === 1) initialContent = infoPage('Giveaways on ZaMarket', [description, 'Each giveaway page says what can be won, who is giving it, how to enter and when the draw happens.'], linksBut('/giveaways'))
  }

  if (base && key && parts[0] !== 'blog' && parts[0] !== 'search') {
    const productSlug = parts[0] === 'p' && parts.length === 2 ? parts[1]
      : parts.length === 2 && !RESERVED.has(parts[0]) ? parts[1] : null
    const vendorSlug = parts[0] === 'store' && parts.length === 2 ? parts[1]
      : parts.length === 1 && !RESERVED.has(parts[0]) ? parts[0]
      // an affiliate's shop link: the shop's own preview, the link left intact
      : parts[0] === 'r' && parts.length === 4 && parts[2] === 'shop' ? parts[3] : null

    if (productSlug) {
      const { ok, item: p } = await getOne(`public_products?slug=eq.${encodeURIComponent(productSlug)}&select=name,description,price,images,category,vendor_name,rating,review_count,fulfilment,offering_type,page,slug,vendor_slug,status,stock_available`, base, key)
      if (ok && !p) { const to = await movedSlug(base, key, productSlug); if (to) return movedTo(`/${parts[0] === 'p' ? 'p' : encodeURIComponent(parts[0])}/${encodeURIComponent(to)}`, current.search) }
      // A temporary Supabase failure MUST NOT mark all catalogue pages noindex.
      if (ok && !p) robots = 'noindex,follow'
      if (p) {
        canonical = p.vendor_slug ? `${SITE}/${p.vendor_slug}/${p.slug}` : `${SITE}/p/${p.slug}`
        shareTitle = `${p.name}${Number.isFinite(Number(p.price)) ? `, ${money(p.price)}` : ''} | ${SHOP}`
        title = p.page?.seo?.title || fitTitle([shareTitle, `${p.name} | ${SHOP}`])
        description = clip(p.page?.seo?.description || p.description || `${p.name} on ZaMarket, Lusaka, Zambia.`)
        if (typeof p.images?.[0] === 'string' && /^https:\/\//i.test(p.images[0])) image = p.images[0]
        schema = {
          '@context': 'https://schema.org', '@type': 'Product', name: p.name,
          description: clip(p.description || p.name, 300),
          image: (p.images || []).filter(x => typeof x === 'string' && /^https:\/\//i.test(x)),
          category: p.category || undefined,
          brand: p.vendor_name ? { '@type': 'Brand', name: p.vendor_name } : undefined,
          offers: Number.isFinite(Number(p.price)) && Number(p.price) >= 0
            ? {
                '@type': 'Offer', url: canonical, price: Number(p.price), priceCurrency: 'ZMW',
                // What Google prints beside the price. It is read from the
                // product's real state, never assumed: claiming "in stock"
                // for something that is not gets a listing demoted.
                availability: availabilityOf(p),
                itemCondition: 'https://schema.org/NewCondition',
                seller: { '@type': 'Organization', name: p.vendor_name || SHOP },
              }
            : undefined,
          aggregateRating: Number(p.rating) > 0 && Number(p.review_count) > 0
            ? { '@type': 'AggregateRating', ratingValue: p.rating, reviewCount: p.review_count }
            : undefined,
        }
        initialContent = fallback(p.name, p.description || `${p.name} available from ${p.vendor_name || 'a local seller'} on ZaMarket.`, canonical)
        if (p.offering_type === 'vehicle') {
          const car = vehicleSeo(p, canonical)
          shareTitle = car.title
          title = p.page?.seo?.title || car.searchTitle
          description = clip(p.page?.seo?.description || car.description)
          schema = car.schema
          initialContent = fallback(car.heading, car.description, canonical)
        }
        initialContent = withLinks(initialContent, await rpcLinks(base, key, 'page_links', p.slug))
      }
    } else if (vendorSlug) {
      const { ok, item: v } = await getOne(`public_vendors?slug=eq.${encodeURIComponent(vendorSlug)}&select=business_name,description,about,tagline,category,town,rating,review_count,slug,logo_url,cover_url,opening_hours`, base, key)
      if (ok && !v) robots = 'noindex,follow'
      if (v) {
        canonical = `${SITE}/${v.slug}`
        title = `${v.business_name}${v.town ? `, ${v.town}` : ''} | ${SHOP}`
        const own = String(v.description || v.tagline || v.about || '').trim()
        const facts = `${v.business_name}${v.category ? `, ${String(v.category).toLowerCase()}` : ''} in ${v.town || 'Lusaka'}, Zambia. See their products and order on ZaMarket.`
        description = clip(own.length >= 60 ? own : `${facts}${own ? ` ${own}` : ''}`)
        // The seller's own picture, so sharing a shop link shows THEIR shop
        // and not our logo. Their cover first, then their mark; the generic
        // ZaMarket image only when they have uploaded neither.
        const vendorPic = [v.cover_url, v.logo_url].find(x => typeof x === 'string' && /^https:\/\//i.test(x))
        if (vendorPic) image = vendorPic
        // A more specific business type than "Store", so a search for someone
        // who bakes can match a bakery rather than a generic shop. Falls back
        // to Store when the trade is not one we can name confidently — a
        // wrong type is worse than a general one.
        schema = {
          '@context': 'https://schema.org', '@type': businessType(v.category),
          name: v.business_name, url: canonical, description,
          image: vendorPic || undefined,
          address: { '@type': 'PostalAddress', addressLocality: v.town || 'Lusaka', addressCountry: 'ZM' },
          areaServed: { '@type': 'City', name: v.town || 'Lusaka' },
          aggregateRating: Number(v.rating) > 0 && Number(v.review_count) > 0
            ? { '@type': 'AggregateRating', ratingValue: v.rating, reviewCount: v.review_count } : undefined,
        }
        // What a crawler sees before any JavaScript runs. The trade, the
        // area and the hours in plain words, because that is what someone
        // searching "who bakes cakes in Kabwata" is actually matching.
        const hrs = hoursText(v.opening_hours)
        const goods = await fetch(`${base}/rest/v1/public_products?vendor_slug=eq.${encodeURIComponent(v.slug)}&status=eq.published&select=name,slug,price&order=created_at.desc&limit=40`, { headers: { apikey: key }, signal: AbortSignal.timeout(2000) }).then((r) => (r.ok ? r.json() : []), () => [])
        const goodsLinks = (Array.isArray(goods) ? goods : []).filter((x) => x && x.slug).map((x) => ({ url: `/p/${x.slug}`, label: `${x.name}${Number.isFinite(Number(x.price)) ? ` · ${money(x.price)}` : ''}` }))
        initialContent = fallback(v.business_name, description, canonical)
          .replace('</main>', `${paragraph(`${v.business_name} is ${v.category ? `a ${String(v.category).toLowerCase()} business` : 'a business'}${v.town ? ` in ${v.town}` : ' in Lusaka'}, Zambia, selling on ZaMarket. ZaMarket reviews every seller before they can list, and a real person confirms each order before any money moves.`)}${hrs.length ? `<p>Opening hours — ${esc(hrs.join('; '))}</p>` : ''}${linksHtml(goodsLinks, `Products from ${v.business_name}`)}${linksHtml([{ url: '/sellers', label: 'More local sellers in Lusaka' }, { url: '/', label: 'Shop on ZaMarket' }], 'More on ZaMarket')}</main>`)
      }
    }
  }

  const types = [].concat(schema?.['@type'] || [])
  const ogType = types.includes('Article') ? 'article' : types.includes('Product') ? 'product' : 'website'
  const head = `
    <title>${esc(title)}</title>
    <meta name="description" content="${esc(description)}" />
    <meta name="robots" content="${robots}" />
    <link rel="canonical" href="${esc(canonical)}" />
    <meta property="og:type" content="${ogType}" />
    <meta property="og:site_name" content="${SHOP}" />
    <meta property="og:title" content="${esc(shareTitle || title)}" />
    <meta property="og:description" content="${esc(description)}" />
    <meta property="og:image" content="${esc(image)}" />
    <meta property="og:url" content="${esc(parts[0] === 'r' ? `${SITE}${current.pathname}` : canonical)}" />
    <meta property="og:locale" content="en_ZM" />
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:title" content="${esc(shareTitle || title)}" />
    <meta name="twitter:description" content="${esc(description)}" />
    <meta name="twitter:image" content="${esc(image)}" />
    ${schema ? `<script type="application/ld+json" data-zm-edge-jsonld="true" data-zm-edge-path="${esc(current.pathname)}">${JSON.stringify(schema).replace(/</g, '\\u003c')}</script>` : ''}`

  let html = await response.text()
  html = html
    .replace(/<title>[^<]*<\/title>/gi, '')
    .replace(/<meta\s+name=["'](?:description|robots)["'][^>]*>/gi, '')
    .replace(/<link\s+rel=["']canonical["'][^>]*>/gi, '')
    .replace('</head>', `${head}</head>`)
  if (initialContent) html = html.replace('<div id="root"></div>', `<div id="root">${initialContent}</div>`)
  const headers = new Headers(response.headers)
  headers.delete('content-length')
  headers.delete('content-encoding')
  headers.set('content-type', 'text/html; charset=utf-8')
  headers.set('cache-control', 'public, max-age=120')
  return new Response(html, { status: response.status, headers })
}

export const config = { path: '/*', excludedPath: ['/car/*', '/assets/*', '/*.png', '/*.jpg', '/*.svg', '/*.ico', '/*.xml', '/*.txt'] }
