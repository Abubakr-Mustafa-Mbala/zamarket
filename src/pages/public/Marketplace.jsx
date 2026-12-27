import { homeFor } from '../../lib/homeFor'
import { OfferingPage } from './Offering'
import { useTheme } from '../../lib/theme'
import PageLinks from '../../components/PageLinks'
import VendorStorefront, { anchorFor } from '../../components/storefront/VendorStorefront'
import { Fragment, Suspense, lazy, useEffect, useMemo, useState, useRef } from 'react'
import { Link, useParams, useNavigate, Outlet, useLocation, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { track, trackVisit, arriveWithRef } from '../../lib/traffic'
import { useCart, useSentBy } from '../../lib/cart'
import { withRef } from '../../lib/waRef'
import { useSaved } from '../../lib/saved'
import { useAuth } from '../../lib/auth'
import { money } from '../../lib/format'
import { Stars, Modal, Field, Input, useToast, Loading } from '../../components/ui'
import ErrorBoundary from '../../components/ErrorBoundary'
import BrandMark from '../../components/BrandMark'
import JournalHighlights from '../../components/JournalHighlights'
import { offerCopy, useCountdown, DEAL_TYPES, CONDITION_TYPES } from '../../lib/offers'
import { howText, aheadPoints, isAhead } from '../../lib/madeToOrder'
import RequestItem from '../../components/RequestItem'
const AHEAD_TITLE = { salam: 'Order ahead · not in stock yet', wakala: 'We buy it for you', request: 'On request · not in stock yet' }
import { iconFor } from '../../lib/categories'
import { useDepartments, useShopInfo, isFood } from '../../lib/departments'
import { payLine } from '../../lib/paymentWords'
import { commissionLabel } from '../../lib/economics'
import PhotoViewer from '../../components/PhotoViewer'
import LunchPromo from '../../components/LunchPromo'
import { pickMosaic, chosenSlugs, HomeHero } from '../../components/Showcase'
import OfferHighlights from '../../components/OfferHighlights'
import VehicleCard from '../../components/vehicle/VehicleCard'
import TrustPanel from '../../components/TrustPanel'
import OfferingCard from '../../components/OfferingCard'
import AskWidget from '../../components/AskWidget'
import { ProductQuestions } from './Questions'
import { setAskContext } from '../../lib/questions'
import Icon from '../../lib/icons'
import { detectChannel, rememberChannel } from '../../lib/channel'
import { frontPageOrder, departmentShelves, justAdded, pickedForFront } from '../../lib/frontPage'
import { startTracking, trackPage, trackViewItem, trackAddToCart } from '../../lib/analytics'
import { useSeo, productSeo } from '../../lib/seo'
import { productRelevance } from '../../lib/productDiscovery'
import { productShareUrl, storeShareUrl } from '../../lib/affiliateLinks'
import { fetchCataloguePages } from '../../lib/paginatedCatalogue'
import { sized } from '../../lib/img'
import { LEGAL_LINE } from '../../lib/company'

// Poster and sharing tools are heavy (QR codes, image drawing); they load the
// moment someone opens them, not with every page.
const PromoKit = lazy(() => import('../../components/PromoKit'))
const ShareProduct = lazy(() => import('../../components/ShareProduct'))
const ShareStore = lazy(() => import('../../components/ShareStore'))

// ---------- shared catalogue loader ----------
// Cache successful reads briefly; never cache a failed/partial response as an
// empty marketplace. A shared in-flight promise avoids duplicate requests.
const CATALOGUE_TTL_MS = 5 * 60 * 1000
// The last catalogue this browser saw is kept on the phone, so a returning
// visitor sees the shop at once while a fresh copy loads quietly behind it.
const SAVED_KEY = 'zm-catalogue-v1'
const SAVED_MAX_AGE_MS = 12 * 60 * 60 * 1000
function readSavedCatalogue() {
  try {
    const raw = localStorage.getItem(SAVED_KEY)
    if (!raw) return null
    const saved = JSON.parse(raw)
    if (!saved?.data?.products || Date.now() - saved.at > SAVED_MAX_AGE_MS) return null
    return saved.data
  } catch { return null }
}
function saveCatalogue(data) {
  try {
    const raw = JSON.stringify({ at: Date.now(), data })
    if (raw.length < 3_000_000) localStorage.setItem(SAVED_KEY, raw)
  } catch { /* storage full or private mode: the shop still works */ }
}
let catalogueCache = readSavedCatalogue()
// 0 = treat the saved copy as stale, so a fresh one is always fetched once
let catalogueFetchedAt = 0
let catalogueRequest = null
const catalogueListeners = new Set()

function publishCatalogue(value) {
  for (const listener of catalogueListeners) listener(value)
}

async function loadCatalogue({ force = false } = {}) {
  if (!force && catalogueCache && Date.now() - catalogueFetchedAt < CATALOGUE_TTL_MS) {
    return catalogueCache
  }
  if (catalogueRequest) return catalogueRequest
  catalogueRequest = (async () => {
    // Supabase limits individual responses; page each public view to avoid
    // hiding products, offers, or vendors once the marketplace grows.
    //
    // Only products are essential. Offers add deal badges and vendors add the
    // sellers shelf, so if either fails the shop still opens without them.
    // Previously all three were awaited together and one failure blanked the
    // whole marketplace: a permission error on public_offers took the shop
    // down for every logged-out visitor while signed-in ones saw nothing wrong.
    const [productsResult, offersResult, vendorsResult, picksResult] = await Promise.allSettled([
      fetchCataloguePages((from, to) => supabase.from('public_products').select('*').order('created_at', { ascending: false }).order('id').range(from, to)),
      fetchCataloguePages((from, to) => supabase.from('public_offers').select('id,product_id,type,name,deal_price,normal_value,units,end_at,remaining').order('id').range(from, to)),
      fetchCataloguePages((from, to) => supabase.from('public_vendors').select('*').order('business_name').order('id').range(from, to)),
      // The hand-picked front page, published as its own small view so that
      // adding it never has to touch public_products.
      fetchCataloguePages((from, to) => supabase.from('front_page_picks').select('id,front_rank').order('front_rank').order('id').range(from, to)),
    ])

    // Without products there is no marketplace. A dropped connection on a
    // phone network gets one quiet second try before anything is shown.
    let products
    if (productsResult.status === 'rejected') {
      await new Promise((ok) => setTimeout(ok, 1200))
      const again = await Promise.allSettled([fetchCataloguePages((from, to) => supabase.from('public_products').select('*').order('created_at', { ascending: false }).order('id').range(from, to))])
      if (again[0].status === 'rejected') throw productsResult.reason
      products = again[0].value
    } else products = productsResult.value

    const optional = (result, label) => {
      if (result.status === 'fulfilled') return result.value
      console.error(`Catalogue: ${label} unavailable, continuing without it.`, result.reason)
      return []
    }
    const offers = optional(offersResult, 'offers')
    const vendors = optional(vendorsResult, 'vendors')

    // Carry the chosen order onto the products themselves, so everything
    // downstream can keep reading p.front_rank.
    const ranks = new Map(optional(picksResult, 'front page picks').map((r) => [r.id, r.front_rank]))
    if (ranks.size) for (const p of products) if (ranks.has(p.id)) p.front_rank = ranks.get(p.id)
    const offersBy = {}
    for (const offer of offers) {
      (offersBy[offer.product_id] = offersBy[offer.product_id] || []).push(offer)
    }
    catalogueCache = { products, offersBy, vendors }
    catalogueFetchedAt = Date.now()
    saveCatalogue(catalogueCache)
    publishCatalogue(catalogueCache)
    return catalogueCache
  })().finally(() => { catalogueRequest = null })
  return catalogueRequest
}

function useCatalogue() {
  const [data, setData] = useState(catalogueCache)
  const [error, setError] = useState('')
  const [ref, setRef] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let active = true
    const update = (value) => { if (active) { setData(value); setError('') } }
    catalogueListeners.add(update)
    loadCatalogue({ force: attempt > 0 }).then(update).catch((e) => {
      // With a saved copy on the phone, a failed refresh keeps showing it.
      if (active && !catalogueCache?.products) {
        console.error('Catalogue request failed:', e)
        // Customers never see the technical message, only a short reference
        // (a database code, or NET for a dropped connection) that tells the
        // team, from a screenshot, what went wrong.
        setRef(String(e?.code || (/fetch|network|load failed/i.test(String(e?.message || '')) ? 'NET' : 'APP')).replace(/[^\w-]/g, '').slice(0, 12))
        setError('We could not connect to the marketplace. Please try again.')
      }
    })
    return () => { active = false; catalogueListeners.delete(update) }
  }, [attempt])
  return { data, error, errorRef: ref, retry: () => setAttempt((n) => n + 1) }
}

function CatalogueUnavailable({ error, errorRef, retry }) {
  if (!error) return <Loading />
  return (
    <div className="catalogue-unavailable" role="alert">
      <h2>We couldn't load the marketplace</h2>
      <p>{error}</p>
      {errorRef && <small className="catalogue-detail">Ref {errorRef}</small>}
      <button type="button" className="btn primary" onClick={retry}>Try again</button>
    </div>
  )
}

// Departments with nothing in them are hidden from shoppers — an empty shelf looks abandoned.
function useStockedDepartments(all) {
  const { data } = useCatalogue()
  return useMemo(() => {
    if (!data) return []
    const have = new Set((data.products || []).map((p) => p.category))
    return all.filter((d) => have.has(d.name))
  }, [data, all])
}

const isOut = (p) => p.fulfilment === 'in_stock' && (p.status === 'out_of_stock' || (p.owner_type === 'founder' && p.stock_available <= 0))
const dealFor = (offersBy, id) => (offersBy[id] || []).find((o) => DEAL_TYPES.includes(o.type))

function Price({ value, size }) {
  const v = Number(value || 0)
  const [whole, dec] = v.toFixed(2).split('.')
  return (
    <span className={`price-tag ${size || ''}`} aria-label={money(v)}>
      <span className="pt-cur">K</span><span className="pt-whole">{Number(whole).toLocaleString('en-ZM')}{dec !== '00' && `.${dec}`}</span>
    </span>
  )
}

// ---------- shell ----------
// The hero belongs to the sellers. Each vendor picks up to six products to
// feature from their own store, and this rotates through them — one product per
// seller, so the front page spreads across businesses. The shopper sees the
// product, the price and whose shop it comes from, and goes straight there.
//
// The founder's own marketing slots still take the stage when one is live
// (FounderHero below); this is what the homepage shows the rest of the time.
function VendorHero() {
  const [slides, setSlides] = useState(null)
  const [i, setI] = useState(0)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    supabase.rpc('storefront_hero', { p_limit: 6 })
      .then(({ data, error }) => setSlides(!error && Array.isArray(data) ? data : []))
      .catch(() => setSlides([]))
  }, [])

  const n = slides?.length || 0
  const at = n ? i % n : 0

  // Count the exposure so the vendor sees it in their own numbers.
  useEffect(() => {
    if (!n) return
    const id = slides[at]?.product_id
    if (id) supabase.rpc('hero_seen', { p_product: id })
  }, [slides, at, n])

  useEffect(() => {
    if (n < 2 || paused) return
    const t = setInterval(() => setI((x) => x + 1), 6500)
    return () => clearInterval(t)
  }, [n, paused])

  if (slides === null) return <div className="vhero vhero-wait" aria-hidden />
  if (!n) return null

  const s = slides[at]
  const v = s.vendor || {}
  const to = v.slug && s.slug ? `/${v.slug}/${s.slug}` : `/p/${s.slug}`
  const enquire = s.sales_model === 'negotiate' || s.sales_model === 'enquire' || s.offering_type === 'vehicle'
  const book = s.fulfilment === 'service' || s.offering_type === 'event'
  const cta = enquire ? 'Enquire' : book ? 'See times' : 'View this'
  const save = s.normal_price ? Number(s.normal_price) - Number(s.price) : 0

  return (
    <section
      className="vhero"
      aria-label="Featured by our sellers"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
    >
      <Link
        to={to}
        className="vhero-stage"
        onClick={() => supabase.rpc('hero_click', { p_product: s.product_id })}
      >
        <span className="vhero-photo">
          {s.image
            ? <img src={sized(s.image)} alt={s.name} key={s.product_id} />
            : <span className="vhero-ph" aria-hidden><Icon.box /></span>}
          {save > 0 && <span className="vhero-save">Save {money(save)}</span>}
        </span>

        <span className="vhero-copy">
          <span className="vhero-eyebrow">
            {s.chosen_by_vendor ? 'Chosen by the seller' : 'On ZaMarket now'}
            {s.category ? <em> · {s.category}</em> : null}
          </span>
          <span className="vhero-name">{s.name}</span>
          <span className="vhero-price">
            <Price value={s.price} size="lg" />
            {s.normal_price && <span className="vhero-was">{money(s.normal_price)}</span>}
            {enquire && <span className="vhero-asking">asking</span>}
          </span>
          {s.rating ? (
            <span className="vhero-rating"><Stars n={s.rating} /> {s.rating} ({s.review_count})</span>
          ) : null}
          <span className="vhero-cta btn primary">{cta} <Icon.arrow /></span>
        </span>
      </Link>

      {v.name && (
        <Link to={`/${v.slug}`} className="vhero-seller" onClick={(e) => e.stopPropagation()}>
          {v.logo
            ? <img src={v.logo} alt="" />
            : <span className="vhero-mark" aria-hidden>{v.name.slice(0, 1)}</span>}
          <span className="vhero-seller-text">
            <b>{v.name}</b>
            <em>
              {[v.town, v.completed_orders > 0 && `${v.completed_orders} order${v.completed_orders === 1 ? '' : 's'} delivered`]
                .filter(Boolean).join(' · ') || 'Selling on ZaMarket'}
            </em>
          </span>
          <span className="vhero-visit">Visit shop <Icon.arrow /></span>
        </Link>
      )}

      {n > 1 && (
        <div className="vhero-dots" role="tablist" aria-label="Featured products">
          {slides.map((x, k) => (
            <button
              key={x.product_id}
              role="tab"
              aria-selected={k === at}
              className={k === at ? 'on' : ''}
              onClick={() => { setI(k); setPaused(true) }}
              aria-label={`${x.name}${x.vendor?.name ? ` from ${x.vendor.name}` : ''}`}
            />
          ))}
        </div>
      )}
    </section>
  )
}

// The founder's own marketing slot. It only appears when one has been set, and
// when it does it replaces the vendor rotation for as long as it runs.
function FounderHero() {
  const [slots, setSlots] = useState(null)
  const [i, setI] = useState(0)
  useEffect(() => { supabase.rpc('featured_now').then(({ data }) => setSlots(data || [])).catch(() => setSlots([])) }, [])
  useEffect(() => {
    if (!slots?.length) return
    supabase.rpc('featured_seen', { p_slot: slots[i % slots.length].id }).then(() => {}, () => {})
    if (slots.length < 2) return
    const t = setInterval(() => setI((x) => x + 1), 7000)
    return () => clearInterval(t)
  }, [slots, i])
  if (slots === null) return null
  if (!slots.length) return null
  const f = slots[i % slots.length]
  const v = f.vendor || {}
  return (
    <section className="featured-hero">
      <div className="fh-media" style={f.image_url ? { backgroundImage: `url(${f.image_url})` } : undefined} aria-hidden />
      <div className="fh-body">
        <span className="fh-eyebrow">{f.eyebrow}</span>
        <h2>{f.headline}</h2>
        {f.sub && <p>{f.sub}</p>}
        {v.name && (
          <span className="fh-vendor">
            {v.logo ? <img src={v.logo} alt="" /> : <span className="fh-mark">{v.name.slice(0, 1)}</span>}
            <span>{v.name}</span>
            {v.rating ? <span className="fh-rating"><Icon.star /> {v.rating}</span> : null}
          </span>
        )}
        <Link to={f.product?.slug ? `/p/${f.product.slug}` : f.link} className="btn hero-cta" onClick={() => supabase.rpc('featured_click', { p_slot: f.id })}>
          {f.cta} <Icon.arrow />
        </Link>
        {f.product && (
          <Link to={`/p/${f.product.slug}`} className="fh-product">
            {f.product.image ? <img src={sized(f.product.image)} alt="" /> : <span className="fh-mark"><Icon.box /></span>}
            <span><em>Featured</em>{f.product.name}<b>{money(f.product.price)}</b></span>
          </Link>
        )}
      </div>
      {slots.length > 1 && (
        <div className="fh-dots">{slots.map((s2, k) => <button key={s2.id} className={k === i % slots.length ? 'on' : ''} onClick={() => setI(k)} aria-label={`Show ${s2.headline}`} />)}</div>
      )}
    </section>
  )
}

// What the homepage shows is decided by the marketplace, not hard-coded here.
// A section only appears when there is enough in it.
// Somewhere to reach a person. The number and links come from Settings, so the
// founder's own phone never has to be hard-coded, and each one only appears
// once it has actually been filled in.
export function HelpStrip({ compact = false }) {
  const { settings } = useAuth()
  const phone = (settings?.company_phone || '').trim()
  const whatsapp = (settings?.company_whatsapp || '').trim()
  const sentBy = useSentBy()
  const instagram = (settings?.social_instagram || '').trim()
  if (!phone && !whatsapp && !instagram) return null

  const waLink = whatsapp && `https://wa.me/${whatsapp.replace(/[^\d]/g, '')}${sentBy ? `?text=${encodeURIComponent(withRef('Hi ZaMarket,', sentBy))}` : ''}`
  const igLink = instagram && (instagram.startsWith('http')
    ? instagram
    : `https://instagram.com/${instagram.replace(/^@/, '')}`)

  return (
    <section className={`help-strip ${compact ? 'compact' : ''}`} aria-label="Contact ZaMarket">
      {!compact && (
        <p className="hs-lead">
          <strong>Something wrong with an order?</strong>
          <span>Talk to a person at ZaMarket, not to the seller.</span>
        </p>
      )}
      <div className="hs-links">
        {phone && <a href={`tel:${phone.replace(/\s/g, '')}`} className="hs-link"><Icon.phone /> {phone}</a>}
        {waLink && <a href={waLink} className="hs-link" target="_blank" rel="noreferrer"><Icon.message /> WhatsApp</a>}
        {igLink && <a href={igLink} className="hs-link" target="_blank" rel="noreferrer"><Icon.camera /> Instagram</a>}
      </div>
    </section>
  )
}

// A seller's own products, so a seller card can show its real shelf.
function byVendor(products) {
  const m = {}
  for (const p of products) if (p.vendor_id) (m[p.vendor_id] = m[p.vendor_id] || []).push(p)
  return m
}

function Merchandised({ products, vendors, offersBy, excludeIds = [] }) {
  const [sections, setSections] = useState(null)
  useEffect(() => {
    supabase.rpc('home_sections', { p_min: 2 })
      .then(({ data, error }) => setSections(!error && data?.length ? data : fallbackSections(products)))
      .catch(() => setSections(fallbackSections(products)))
  }, [products.length])
  const byId = useMemo(() => Object.fromEntries(products.map((p) => [p.id, p])), [products])
  const shelves = useMemo(() => byVendor(products), [products])
  if (!sections) return <Loading shape="cards" />

  return (
    <>
      {[...sections].sort((a, b) => Number(a.kind === 'vendors') - Number(b.kind === 'vendors')).map((s) => {
        if (s.kind === 'vendors') {
          if (!vendors?.length) return null
          return (
            <section key={s.key} className="sellers-band home-sellers-bottom">
              <div className="shelf-head"><h2>Shop by store</h2><Link to="/sellers">All stores</Link></div>
              <div className="seller-strip">
                {vendors.slice(0, 5).map((v) => <SellerCard key={v.id} v={v} shelf={shelves[v.id] || []} />)}
              </div>
            </section>
          )
        }
        const excluded = new Set(excludeIds)
        const items = (s.ids || []).map((id) => byId[id]).filter((p) => p && !excluded.has(p.id))
        if (items.length < 2) return null
        return (
          <Row key={s.key} title={s.title} link={s.link} weighted={false}>
            {items.slice(0, 12).map((p) => <OfferingCard key={p.id} p={p} deal={dealFor(offersBy, p.id)} />)}
          </Row>
        )
      })}
    </>
  )
}

// If the marketplace can't answer — an older database, a dropped connection —
// the shop still fills itself from what it already has in hand.
function fallbackSections(products) {
  const pick = (test) => products.filter(test).map((p) => p.id)
  const out = [
    { key: 'just_added', title: 'Just added', sub: 'New on ZaMarket', link: '/search',
      ids: [...products].sort((a, b) => new Date(b.created_at) - new Date(a.created_at)).slice(0, 12).map((p) => p.id) },
    { key: 'services', title: 'Services you can book', sub: 'Booked by date and time', link: '/search?type=service',
      ids: pick((p) => p.fulfilment === 'service' && !['course', 'class'].includes(p.offering_type)) },
    { key: 'courses', title: 'Learn something new', sub: 'Courses and training', link: '/search?type=course',
      ids: pick((p) => ['course', 'class'].includes(p.offering_type)) },
    { key: 'vehicles', title: 'Vehicles for sale', sub: 'Enquire and agree the price directly', link: '/motors',
      ids: pick((p) => p.offering_type === 'vehicle') },
    { key: 'made_to_order', title: 'Made to order', sub: 'Order a few days ahead', link: '/search',
      ids: pick((p) => p.fulfilment === 'made_to_order') },
  ].map((x) => ({ ...x, kind: 'products' })).filter((x) => x.ids.length >= 2)
  out.push({ key: 'local_sellers', kind: 'vendors', title: 'The businesses behind ZaMarket', sub: 'Every order handled by us, supplied by a local business', link: '/sellers' })
  return out
}


// The old footer was four full columns of links, which on a phone filled almost
// the whole screen. Now it is one compact bar — the links sit in groups that are
// collapsed on a phone and open on a wide screen — and it is the only place on
// the site that asks anyone to sell or to become an affiliate.
function FooterGroup({ title, children }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`sf-group ${open ? 'open' : ''}`}>
      <button type="button" className="sf-title" onClick={() => setOpen(!open)} aria-expanded={open}>
        {title}<span className="sf-caret" aria-hidden>{open ? '−' : '+'}</span>
      </button>
      <div className="sf-links">{children}</div>
    </div>
  )
}

function ShopFooter({ user, home, giveaway }) {
  return (
    <footer className="shop-footer">
      <div className="sf-groups">
        <FooterGroup title="Shop">
          <Link to="/search">All products</Link>
          <Link to="/search?deals=1">Today's deals</Link>
          {giveaway && <Link className="shop-giveaway-live" to={`/giveaways/${encodeURIComponent(giveaway)}`}><Icon.gift /> Live giveaway</Link>}
          <Link to="/sellers">Sellers</Link>
          <Link to="/motors">ZaMarket Motors</Link>
          <Link to="/blog">The ZaMarket Journal</Link>
          <Link to="/review">Rate an order</Link>
        </FooterGroup>
        <FooterGroup title="ZaMarket">
          <Link to="/how-it-works">How ZaMarket works</Link>
          <Link to="/questions">Questions and answers</Link>
          <Link to="/protection">If something goes wrong</Link>
          <Link to="/about">About us and contacts</Link>
        </FooterGroup>
        <FooterGroup title="Your account">
          <Link to={user ? home : '/login'}>{user ? 'Your account' : 'Sign in'}</Link>
          <Link to="/cart">Cart</Link>
          <Link to="/saved">Saved items</Link>
        </FooterGroup>
        {/* Company and affiliate programme links stay accessible in the footer. */}
        <FooterGroup title="Work with us">
          <Link to="/grow">Sell on ZaMarket</Link>
          <Link to="/affiliates">Become an affiliate</Link>
        </FooterGroup>
      </div>
      <HelpStrip compact />
      <div className="sf-base">
        <span className="wordmark on-mint">ZaMarket</span>
        <span>© {new Date().getFullYear()} {LEGAL_LINE} · Lusaka, Zambia</span>
      </div>
    </footer>
  )
}

function BottomBar() {
  const { count } = useCart()
  const saved = useSaved()
  const loc = useLocation()
  const here = loc.pathname
  // Motors has its own tab so cars are one tap away from anywhere; Today's
  // deals stays first in the strip under the search bar.
  const items = [
    { to: '/', label: 'Home', icon: <Icon.house />, on: here === '/' },
    { to: '/categories', label: 'Categories', icon: <Icon.grid />, on: here.startsWith('/categories') },
    { to: '/motors', label: 'Motors', icon: <Icon.car />, on: here.startsWith('/motors') },
    { to: '/saved', label: 'Saved', icon: <Icon.heart />, badge: saved.count, on: here.startsWith('/saved') },
    { to: '/cart', label: 'Cart', icon: <Icon.cart />, badge: count, on: here.startsWith('/cart') || here.startsWith('/checkout') },
  ]
  return (
    <nav className="bottom-bar" aria-label="Main">
      {items.map((i) => {
        const on = i.on
        return (
          <Link key={i.label} to={i.to} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>
            <span className="bb-icon">{i.icon}{i.badge > 0 && <em>{i.badge}</em>}</span>
            <span>{i.label}</span>
          </Link>
        )
      })}
    </nav>
  )
}

function ThemeToggle() {
  const [theme, setTheme] = useTheme()
  const light = theme === 'light'
  return (
    <button type="button" className="theme-toggle" onClick={() => setTheme(light ? 'dark' : 'light')}
      aria-label={light ? 'Switch to dark mode' : 'Switch to light mode'} title={light ? 'Dark mode' : 'Light mode'}>
      {light ? (
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z" /></svg>
      ) : (
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
      )}
    </button>
  )
}

export function PublicShell() {
  const DEPARTMENTS = useDepartments()
  const stocked = useStockedDepartments(DEPARTMENTS)
  const { count, subtotal } = useCart()
  const { user, role, profile, settings: siteSettings } = useAuth()
  const { pathname } = useLocation()
  const nav = useNavigate()
  const [sp] = useSearchParams()
  const [q, setQ] = useState(sp.get('q') || '')
  const [cat, setCat] = useState(sp.get('cat') || '')
  useEffect(() => { setQ(sp.get('q') || ''); setCat(sp.get('cat') || '') }, [sp])

  // A giveaway link appears only while a campaign is genuinely open. An
  // always-on "Win now" button that leads to nothing teaches people to ignore
  // it, which is the opposite of what the campaign is for.
  const [activeGiveaway, setActiveGiveaway] = useState(null)
  useEffect(() => {
    let alive = true
    const check = () => supabase.from('giveaway_campaigns').select('slug,closes_at')
      .eq('status', 'live').gt('closes_at', new Date().toISOString())
      .order('closes_at', { ascending: true }).limit(1)
      .then(({ data, error }) => { if (alive && !error) setActiveGiveaway(data?.[0]?.slug || null) })
      .catch(() => { /* the shop works without it */ })
    check()
    const onFocus = () => check()
    window.addEventListener('focus', onFocus)
    return () => { alive = false; window.removeEventListener('focus', onFocus) }
  }, [])

  // Remember which platform this visit came from, once, on arrival. It is
  // read from ?src= on the link rather than from the referrer, because
  // WhatsApp — where most of this will be shared — sends no referrer and
  // would otherwise be indistinguishable from someone typing the address in.
  // Kept for 30 days, so a status seen on Monday still gets Thursday's order.
  // Analytics loads only if a measurement ID has been saved in Settings, and
  // page views are sent by hand because the URL changes without a page load.
  // Once per page: the settings arrive in two steps (saved copy, then fresh),
  // which must not count the same page twice.
  const trackedPath = useRef('')
  useEffect(() => {
    if (!startTracking(siteSettings) || trackedPath.current === pathname) return
    trackedPath.current = pathname
    trackPage(pathname)
  }, [siteSettings, pathname])

  const seenChannel = useRef(false)
  useEffect(() => {
    if (seenChannel.current) return
    const found = detectChannel(window.location.search, document.referrer)
    if (found) { rememberChannel(found); seenChannel.current = true }
  }, [sp])
  const showBar = count > 0 && !['/cart', '/checkout'].includes(pathname)
  const home = homeFor(role)
  const go = (e) => {
    e.preventDefault()
    const params = new URLSearchParams()
    if (q.trim()) params.set('q', q.trim())
    if (cat) params.set('cat', cat)
    nav(`/search?${params}`)
  }

  return (
    <div className={`shop${pathname === '/checkout' || pathname === '/apply/reseller' ? ' focus-checkout' : ''}`} style={showBar && pathname !== '/checkout' ? { paddingBottom: 88 } : undefined}>
      <a className="skip-link" href="#market-main">Skip to products</a>
      <div className="shop-utility"><div className="shop-utility-inner"><span><Icon.pin /> We deliver across Lusaka</span><span><Link to="/how-it-works">How ordering works <Icon.arrow /></Link><Link to="/protection">Customer support</Link></span></div></div>
      <header className="shop-header">
        <div className="shop-bar">
          <Link to="/" className="wordmark" aria-label="ZaMarket home"><BrandMark size={32} /><span className="wordmark-text"><b>ZaMarket</b><i>zamarket.shop</i></span></Link>
          <div className="deliver-to hide-mobile">
            <span className="dt-small">Delivering in</span>
            <span className="dt-big">Lusaka &amp; beyond</span>
          </div>
          <form className="shop-search" onSubmit={go} role="search">
            <select aria-label="Department" value={cat} onChange={(e) => setCat(e.target.value)} className="hide-mobile">
              <option value="">All</option>
              {stocked.map((d) => <option key={d.name} value={d.name}>{d.name}</option>)}
            </select>
            <input aria-label="Search ZaMarket" placeholder="Search products, cakes, services…" value={q} onChange={(e) => setQ(e.target.value)} />
            <button type="submit" aria-label="Search">
              <Icon.search />
            </button>
          </form>
          <Link to={user ? home : '/login'} className="header-link">
            <span className="dt-big header-account-label"><Icon.user /> {!user ? 'Sign in' : home !== '/account' ? 'Dashboard' : 'Account'}</span>
          </Link>
          <ThemeToggle />
          <Link to="/cart" className="header-cart" aria-label={`Cart, ${count} items`}>
            <Icon.cart />
            <span className="cart-count">{count}</span>
            <span className="dt-big hide-mobile">Cart</span>
          </Link>
        </div>
        <nav className="dept-strip" aria-label="Shopping departments">
          {[
            ['/', 'Home', pathname === '/'],
            ['/search?deals=1', "Today's deals", pathname === '/search' && sp.get('deals') === '1'],
            ...stocked.slice(0, 4).map((d) => [`/search?cat=${encodeURIComponent(d.name)}`, d.name, pathname === '/search' && sp.get('cat') === d.name]),
            ['/motors', 'Motors', pathname.startsWith('/motors')],
            ['/blog', 'Journal', pathname.startsWith('/blog')],
            ['/sellers', 'Stores', pathname.startsWith('/sellers')],
          ].map(([to, label, on]) => <Link key={to} to={to} className={on ? 'on' : ''} aria-current={on ? 'page' : undefined}>{label}</Link>)}
          {activeGiveaway && <Link className="shop-giveaway-live" to={`/giveaways/${encodeURIComponent(activeGiveaway)}`}><Icon.gift /> Live giveaway</Link>}
        </nav>
      </header>

      {/* The category rail is shop-window furniture. On a product page it
          pushed the price and the buy button off the first screen of a phone,
          so someone who tapped a product saw a photo and had to hunt for how
          to buy it. */}
      <main className={pathname === '/affiliates' ? 'shop-main affiliate-shop-main' : 'shop-main'} id="market-main">
        {/* Only the page swaps; the header, search and nav stay put. */}
        {/* The boundary matters most here: without it a single failed page
            takes the whole marketplace down to a black screen. */}
        <ErrorBoundary home="/">
          <Suspense fallback={<Loading shape="page" />}><Outlet /></Suspense>
        </ErrorBoundary>
      </main>
      <BottomBar />
      <AskWidget raised={showBar} />

      <ShopFooter user={user} home={home} giveaway={activeGiveaway} />

      {showBar && (
        <div className="cart-bar">
          <span>{count} item{count > 1 ? 's' : ''} · {money(subtotal)}</span>
          <Link to="/cart">View cart</Link>
        </div>
      )}
    </div>
  )
}

// /r/:code — affiliate link. Remember the code, then open what they shared:
// a product (/r/:code/:product), a lunch plan (/r/:code/lunch/:slug), a seller's
// shop (/r/:code/shop/:store) or the marketplace front page (/r/:code).
export function ReferralCapture() {
  const { code, product, lunch, store } = useParams()
  const { setRef } = useCart()
  const nav = useNavigate()
  useEffect(() => {
    if (!code) return
    const ref = code.toLowerCase()
    // Keep what the link says before leaving it: who sent the visitor, and
    // where the link was posted (?s=st or the older ?src=status). Without this
    // the tag was lost in the jump to the real page, so affiliate visits were
    // counted with no affiliate and no channel.
    const search = window.location.search
    const found = detectChannel(search, document.referrer)
    if (found) rememberChannel(found)
    arriveWithRef(ref)
    setRef(ref)
    supabase.rpc('track_hit', { p_kind: 'affiliate_click', p_code: ref, p_product: null }).then(() => {}, () => {})
    const go = (path) => { nav(`${path}${search}`, { replace: true }) }
    if (lunch) { go(`/lunch/${lunch}`); return }
    if (store) { go(`/${store}`); return }
    if (!product) { go('/'); return }
    // /r/<code>/<name>: the name can be a product, a car, a shop or a lunch
    // offer, or an older name of one of them. The database says which.
    let done = false
    const fallback = setTimeout(() => { if (!done) { done = true; go(`/p/${product}`) } }, 2500)
    supabase.rpc('ref_target', { p_slug: product }).then(({ data }) => {
      if (done) return
      done = true; clearTimeout(fallback)
      go(typeof data === 'string' && data.startsWith('/') ? data : `/p/${product}`)
    }, () => { if (!done) { done = true; clearTimeout(fallback); go(`/p/${product}`) } })
    return () => clearTimeout(fallback)
  }, [code, product, lunch, store, nav])
  return <Loading />
}

// /go/:code — campaign link. Count the visit, remember the campaign, go to its page.
export function GoLink() {
  const { code } = useParams()
  const { setCampaign } = useCart()
  const nav = useNavigate()
  useEffect(() => {
    const search = window.location.search
    const found = detectChannel(search, document.referrer)
    if (found) rememberChannel(found)
    supabase.rpc('go_link', { p_code: code }).then(({ data }) => {
      const path = data?.path || '/'
      if (data?.found) setCampaign(data.code, path.split('/')[1] || null)
      nav(`${path}${path.includes('?') ? '' : search}`, { replace: true })
    }, () => nav('/', { replace: true }))
  }, [code])
  return <Loading />
}

// Credit a store only when the customer ARRIVED on its link (not when browsing in from the marketplace).
const isEntryPage = () => (window.history.state?.idx ?? 0) === 0

// ---------- home rows ----------
const isCarDept = (name) => /vehicle|\bcars?\b|motor|suv|pickup|truck|\bvans?\b|\bbus(es)?\b/i.test(String(name || ''))
const tileLink = (s) => (s.mixed ? '/search' : isCarDept(s.name) ? '/motors' : `/search?cat=${encodeURIComponent(s.name)}`)
function fillLabel(s, cars) {
  if (isCarDept(s.name)) return cars > 1 ? `See all ${cars} cars in Motors` : 'See the cars in Motors'
  if (s.mixed) return 'See all products'
  return s.total > s.items.length ? `See all ${s.total}` : `See all ${s.name.toLowerCase()}`
}

// The last row of a grid never ends with blank space. Whatever is left of the
// row is taken by one tile that leads on to the rest, over a soft collage of
// the row's own photos. It works out the gap for 4, 3 and 2 columns, so it
// fits the computer, tablet and phone layouts, and hides where a row is full.
function FillTile({ items = [], to, label }) {
  const n = items.length
  if (!n) return null
  const gap = (cols) => (cols - (n % cols)) % cols
  const photos = items.filter((p) => p.images?.[0]).slice(0, 3)
  return (
    <Link to={to} className="fill-tile" style={{ '--g4': gap(4), '--g3': gap(3), '--g2': gap(2) }}
      data-g4={gap(4)} data-g3={gap(3)} data-g2={gap(2)}>
      <span className="fill-tile-bg" aria-hidden>
        {photos.map((p) => <img key={p.id} src={sized(p.images[0])} alt="" loading="lazy" />)}
      </span>
      <span className="fill-tile-text">{label} <Icon.arrow /></span>
    </Link>
  )
}

// ---------- product card ----------
function Row({ title, sub, link, weighted, children }) {
  return (
    <section className="shelf">
      <div className="shelf-head"><h2>{title}{sub && <span className="sub">{sub}</span>}</h2>{link && <Link to={link}>See all</Link>}</div>
      <div className={`shelf-scroll ${weighted ? 'weighted' : ''}`}>{children}</div>
    </section>
  )
}

// ---------- home ----------
export function Storefront() {
  const stocked = useStockedDepartments(useDepartments())
  useSeo({ title: 'ZaMarket | Buy online in Lusaka, Zambia', description: 'Shop phones, home goods, fashion, cakes made to order and local services in Lusaka. Order online and we call you to confirm the price and delivery.' })
  const DEPARTMENTS = useDepartments()
  const { data, error, errorRef, retry } = useCatalogue()
  const { ref } = useCart()
  const { settings: siteSettings } = useAuth()
  const counts = useMemo(() => {
    const m = {}
    for (const p of data?.products || []) m[p.category] = (m[p.category] || 0) + 1
    return m
  }, [data])
  if (!data) return <CatalogueUnavailable error={error} errorRef={errorRef} retry={retry} />
  const { products, offersBy, vendors } = data
  // The shop, arranged by department. Inside each one the sellers still take
  // turns, so a department is fair between shops without a cake landing
  // between a toilet cleaner and a bench saw. See src/lib/frontPage.js.
  //
  // A marketplace with only one or two stocked departments has nothing to
  // group, so it falls back to the single mixed row it had before.
  // The hand-picked window comes first and is left exactly as chosen. It is
  // held out of everything below so nothing appears twice.
  // Food has its own shelf and is kept out of every mixed row.
  const nonFood = products.filter((p) => !isFood(p.category))
  const picked = pickedForFront(nonFood)
  const pickedIds = new Set(picked.map((p) => p.id))
  // When you have picked products for the front page, they lead and
  // everything else waits below, grouped by department in short shelves, so
  // no single shop (a bakery, say) fills the first screens unasked.
  const hasPicks = picked.length > 0
  // Eight is two full rows of four, so a shelf ends on a full row when it can.
  const shelves = departmentShelves(products, { excludeIds: pickedIds, perShelf: hasPicks ? 8 : 12 })
  const useShelves = shelves.length >= 2 || (hasPicks && shelves.length >= 1)
  const frontRow = useShelves ? [] : frontPageOrder(nonFood.filter((p) => !pickedIds.has(p.id))).slice(0, 8)
  const shownIds = [...pickedIds, ...(useShelves ? shelves.flatMap((s) => s.items.map((p) => p.id)) : frontRow.map((p) => p.id))]
  // Nothing is shown twice on the home page: "Just added" and the deals row
  // only carry what no row above them already shows. A row left with too few
  // new things is not shown at all.
  const shownSet = new Set(shownIds)
  const fresh = justAdded(nonFood, 24).filter((p) => !shownSet.has(p.id)).slice(0, 8)
  const freshIds = new Set(fresh.map((p) => p.id))
  const deals = nonFood
    .filter((p) => dealFor(offersBy, p.id) || (p.normal_price && Number(p.normal_price) > Number(p.price)))
    .filter((p) => !shownSet.has(p.id) && !freshIds.has(p.id))
  const scheduled = products.filter((p) => ['made_to_order', 'service'].includes(p.fulfilment))
  const rated = products.filter((p) => p.rating).sort((a, b) => b.rating - a.rating || b.review_count - a.review_count)

  const services = products.filter((p) => p.fulfilment === 'service' && !['course', 'class'].includes(p.offering_type))
  const courses = products.filter((p) => ['course', 'class'].includes(p.offering_type))
  const vehicles = products.filter((p) => p.offering_type === 'vehicle')
  const events = products.filter((p) => p.offering_type === 'event')
  const goods = products.filter((p) => !['course', 'class', 'vehicle', 'event'].includes(p.offering_type) && p.fulfilment !== 'service')
  const card = (p) => <OfferingCard key={p.id} p={p} deal={dealFor(offersBy, p.id)} />

  return (
    <div className="home">
      <HomeHero photos={pickMosaic([...picked, ...products], 3, chosenSlugs(siteSettings?.home_photos))} />
      {ref && <p className="tiny hero-ref">You arrived through an affiliate link. Your purchase can credit the affiliate.</p>}
      {products.length === 0 ? <><OpeningSoon /><JournalHighlights /></> : (
        <>
          {picked.length > 0 && (
            <section className="home-product-first" aria-label="Picked for the front page">
              <div className="shelf-head">
                <h2>Worth a look</h2>
                <Link to="/search">All products <Icon.arrow /></Link>
              </div>
              <div className="home-product-grid">{picked.map(card)}<FillTile items={picked} to="/search" label="See all products" /></div>
            </section>
          )}
          {useShelves ? shelves.map((s, index) => (
            <Fragment key={s.name}>
              <section className="home-dept" aria-label={s.name}>
                <div className="shelf-head">
                  <h2>{s.name}</h2>
                  <Link to={s.mixed ? '/search' : `/search?cat=${encodeURIComponent(s.name)}`}>
                    {s.total > s.items.length ? `All ${s.total}` : 'See all'} <Icon.arrow />
                  </Link>
                </div>
                <div className="home-product-grid">
                  {s.items.map(card)}
                  <FillTile items={s.items} to={tileLink(s)} label={fillLabel(s, vehicles.length)} />
                </div>
              </section>
            </Fragment>
          )) : (
            <>
              <section className="home-product-first" aria-label="Products from local sellers">
                <div className="home-product-grid">
                  {frontRow.map(card)}
                </div>
              </section>
              <JournalHighlights />
            </>
          )}
          {fresh.length >= 2 && (
            <section className="home-dept" aria-label="Just added">
              <div className="shelf-head"><h2>Just added</h2><Link to="/search?sort=new">See all <Icon.arrow /></Link></div>
              <div className="home-product-grid">{fresh.map(card)}<FillTile items={fresh} to="/search?sort=new" label="See everything new" /></div>
            </section>
          )}
          {deals.length >= 2 && (
            <section className="home-dept" aria-label="Deals worth a look">
              <div className="shelf-head"><h2>Deals worth a look</h2><Link to="/search?deals=1">See all <Icon.arrow /></Link></div>
              <div className="home-product-grid">{deals.slice(0, 8).map(card)}<FillTile items={deals.slice(0, 8)} to="/search?deals=1" label="See all deals" /></div>
            </section>
          )}
          {/* Promotions are still supported, but never displace real products
              from the first screen of the marketplace. */}
          <div className="home-featured-lower"><FounderHero /></div>
          <Merchandised products={nonFood} vendors={vendors} offersBy={offersBy}
            excludeIds={[...shownIds, ...freshIds, ...deals.slice(0, 8).map((p) => p.id)]} />
          {/* The journal sits under the products, not between the first two
              shelves. Someone arriving at a shop is here to look at what is
              for sale; the reading is there for them once they have. */}
          <JournalHighlights />
        </>
      )}
      {/* "Grow with ZaMarket" used to sit here as well as in the footer. A
          shopper does not need to be recruited twice on one page, so the
          recruitment lives in the footer only. */}

      {/* The reassurance about phone confirmation belongs at the bottom, after
          someone has seen the products — not above them, where it was taking a
          third of the first screen. One line, and the full version is its own
          page for anyone who wants it. */}
      {products.length > 0 && (
        <Link to="/how-it-works" className="trust-line">
          <span className="tl-icon" aria-hidden><Icon.shield /></span>
          <span>
            <strong>Confirmed by phone before you pay, delivered by us</strong>
            <em>If something goes wrong you come to ZaMarket, not to the seller. Here&rsquo;s how that works</em>
          </span>
          <Icon.arrow />
        </Link>
      )}
    </div>
  )
}

// What a shopper sees before the first seller is live. It is a shop that hasn't
// opened, not a recruitment page: say when, say what's coming, and give them one
// thing to do — leave a number so we can tell them. The "sell with us" pitch is
// in the footer, where it belongs.
function OpeningSoon() {
  // Both hooks must run on every render. Calling useDepartments() a second
  // time inside the `stocked.length ? …` expression made the second call
  // conditional, and React threw error #310 the moment a department went out
  // of stock — which is a blank page, not a missing section.
  const departments = useDepartments()
  const stocked = useStockedDepartments(departments)
  const coming = (stocked.length ? stocked : departments).slice(0, 6)
  return (
    <section className="opening">
      <div className="opening-head">
        <span className="opening-eyebrow">Lusaka</span>
        <h2>The shop opens as soon as the first sellers are live.</h2>
        <p>
          We're signing up bakers, tailors, phone shops and service providers around Lusaka right now.
          The moment there's something to buy, it appears here.
        </p>
        <div className="btn-row">
          <Link to="/how-it-works" className="btn primary"><Icon.info /> How ZaMarket will work</Link>
          <Link to="/sellers" className="btn"><Icon.house /> See who's joined</Link>
        </div>
      </div>
      {coming.length > 0 && (
        <ul className="opening-depts" aria-label="What is coming">
          {coming.map((d) => (
            <li key={d.name}><span aria-hidden>{d.icon}</span>{d.name}</li>
          ))}
        </ul>
      )}
    </section>
  )
}

function useSeoStore(store) {
  useSeo(store ? {
    title: `${store.business_name}, ${store.category || 'Seller'} in ${store.town || 'Lusaka'} | ZaMarket`,
    description: (store.description || `Shop ${store.business_name} on ZaMarket. Order online and we call you to confirm.`).slice(0, 160),
  } : {})
}

// Cars and similar are listings, not shelf items: big photo, key facts, asking price.

// A seller card is a shop window, so it shows what is actually on the shelf
// rather than a cover photo and a rating they may not have yet. Three real
// product photos tell a shopper more than any badge.
//
// The verified tick only appears while seller verification is a real process
// (verification_on in settings); otherwise the card makes no claim about them.
function SellerCard({ v, shelf = [] }) {
  const { settings } = useAuth()
  const verifying = settings?.verification_on === 'on'
  // One big photo, then up to three small ones: every card has a shop
  // window that fills it, however many products the seller has.
  // The big photo is the product the seller starred (☆ Feature in their
  // dashboard); with none starred, one is picked at random on each visit.
  const pics = useMemo(() => {
    const all = shelf.filter((p) => p.images?.[0])
    if (!all.length) return []
    const star = all.find((p) => p.featured_in_store)
    const hero = star || all[Math.floor(Math.random() * all.length)]
    return [hero, ...all.filter((p) => p !== hero)].slice(0, 4)
  }, [shelf])
  const count = v.product_count ?? shelf.length

  return (
    <Link to={`/${v.slug}`} className="seller">
      {v.cover_url && <span className="seller-cover-mini" style={{ backgroundImage: `url(${sized(v.cover_url)})` }} aria-hidden="true" />}
      <span className="seller-top">
        {v.logo_url
          ? <img className="seller-mark" src={v.logo_url} alt="" loading="lazy" />
          : <span className="seller-mark" aria-hidden>{v.business_name.slice(0, 1)}</span>}
        <span className="seller-info">
          <span className="seller-name">
            {v.business_name}
            {verifying && v.trust_level === 'verified' && (
              <span className="seller-check" title="Checked by ZaMarket"><Icon.shield /></span>
            )}
          </span>
          <span className="seller-meta">{[v.category, v.town].filter(Boolean).join(' · ') || 'On ZaMarket'}</span>
        </span>
      </span>

      {pics.length > 0 ? (
        <span className="seller-shelf" aria-hidden>
          <span className="ss-pic ss-hero"><img src={sized(pics[0].images[0])} alt="" loading="lazy" /></span>
          {pics.length > 1 && (
            <span className="ss-row">
              {pics.slice(1).map((p) => <span key={p.id} className="ss-pic"><img src={sized(p.images[0])} alt="" loading="lazy" /></span>)}
              {count > pics.length && <span className="ss-more">+{count - pics.length}</span>}
            </span>
          )}
        </span>
      ) : v.tagline ? (
        <span className="seller-tag">{v.tagline}</span>
      ) : null}

      <span className="seller-foot">
        {v.rating
          ? <span className="seller-meta"><Stars n={v.rating} /> {v.rating} ({v.review_count})</span>
          : <span className="seller-meta">{count > 0 ? `${count} item${count === 1 ? '' : 's'} on sale` : 'Setting up their shop'}</span>}
        <span className="seller-count">Visit shop <Icon.arrow /></span>
      </span>
    </Link>
  )
}

export function SellersPage() {
  useSeo({ title: 'Sellers on ZaMarket: local businesses in Lusaka', description: 'Browse the shops, bakers, tailors and services selling on ZaMarket in Lusaka, Zambia.' })
  const { data, error, errorRef, retry } = useCatalogue()
  const shelves = useMemo(() => byVendor(data?.products || []), [data])
  if (!data) return <CatalogueUnavailable error={error} errorRef={errorRef} retry={retry} />
  return (
    <div className="stack">
      <div className="crumbs"><Link to="/">Home</Link><span>Sellers</span></div>
      <h1>Sellers on ZaMarket</h1>
      {data.vendors.length === 0 ? (
        <div className="empty-shop">
          <h2>No shops are live yet</h2>
          <p>We're signing up local businesses around Lusaka. As each one is ready, their shop appears on this page.</p>
          <Link to="/how-it-works" className="btn">How ZaMarket works</Link>
        </div>
      ) : (
        <div className="seller-grid">
          {data.vendors.map((v) => <SellerCard key={v.id} v={v} shelf={shelves[v.id] || []} />)}
        </div>
      )}
    </div>
  )
}

// ---------- search & departments ----------
const SORTS = [['featured', 'Featured'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low'], ['new', 'Newest'], ['rating', 'Top rated']]

export function SearchPage() {
  const DEPARTMENTS = useDepartments()
  const stocked = useStockedDepartments(DEPARTMENTS)
  const [spSeo] = useSearchParams()
  useSeo(spSeo.get('cat')
    ? { title: `${spSeo.get('cat')} in Lusaka | ZaMarket`, description: `Buy ${spSeo.get('cat').toLowerCase()} online in Lusaka. Delivery in Lusaka District, other areas arranged.` }
    : { title: 'All products | ZaMarket Lusaka', noIndex: !!spSeo.get('q') })
  const { data, error, errorRef, retry } = useCatalogue()
  const [sp, setSp] = useSearchParams()
  const [sheet, setSheet] = useState(false)
  const q = (sp.get('q') || '').trim().toLowerCase()
  const cat = sp.get('cat') || ''
  const type = sp.get('type') || ''
  const sort = sp.get('sort') || 'featured'
  const deals = sp.get('deals') === '1'
  const minR = sp.get('rating') === '4'
  const pmin = sp.get('min') || ''
  const pmax = sp.get('max') || ''
  const setParam = (k, v) => { const n = new URLSearchParams(sp); if (v === '' || v == null || v === false) n.delete(k); else n.set(k, v); setSp(n, { replace: true }) }

  const results = useMemo(() => {
    if (!data) return []
    let list = data.products.filter((p) => {
      if (q && productRelevance(p, q) < 0) return false
      if (cat && p.category !== cat) return false
      // Food lives in its own department. Browsing everything never lands on
      // a pizza between a phone and a car; searching for food still finds it.
      if (!cat && !q && isFood(p.category)) return false
      if (type === 'in_stock' && p.fulfilment !== 'in_stock') return false
      if (type === 'made_to_order' && p.fulfilment !== 'made_to_order') return false
      if (type === 'service' && p.fulfilment !== 'service') return false
      if (type === 'vehicle' && p.offering_type !== 'vehicle') return false
      if (type === 'scheduled' && !['made_to_order', 'service'].includes(p.fulfilment)) return false
      if (deals && !(dealFor(data.offersBy, p.id) || (p.normal_price && Number(p.normal_price) > Number(p.price)))) return false
      if (minR && !(p.rating >= 4)) return false
      if (pmin && Number(p.price) < Number(pmin)) return false
      if (pmax && Number(p.price) > Number(pmax)) return false
      return true
    })
    const by = {
      price_asc: (a, b) => a.price - b.price,
      price_desc: (a, b) => b.price - a.price,
      new: (a, b) => (b.created_at || '').localeCompare(a.created_at || ''),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0),
      featured: (a, b) => Number(isOut(a)) - Number(isOut(b)) || (q ? productRelevance(b, q) - productRelevance(a, q) : 0) || Number(!!dealFor(data.offersBy, b.id)) - Number(!!dealFor(data.offersBy, a.id)),
    }[sort]
    return [...list].sort(by)
  }, [data, q, cat, type, sort, deals, minR, pmin, pmax])

  if (!data) return <CatalogueUnavailable error={error} errorRef={errorRef} retry={retry} />
  const heading = deals ? "Today's deals" : cat || (q ? `Results for “${sp.get('q')}”` : 'All products')
  const active = [cat, type, deals, minR, pmin, pmax].filter(Boolean).length

  const filters = (
    <div className="filters">
      <div className="f-group">
        <h4>Department</h4>
        <button type="button" className={!cat ? 'on' : ''} onClick={() => setParam('cat', '')}>All departments</button>
        {stocked.map((d) => <button type="button" key={d.name} className={cat === d.name ? 'on' : ''} onClick={() => setParam('cat', d.name)}>{d.name}</button>)}
      </div>
      <div className="f-group">
        <h4>How it's sold</h4>
        {[['', 'Everything'], ['in_stock', 'Ready to deliver'], ['made_to_order', 'Made to order'], ['service', 'Services and bookings']].map(([v, l]) => (
          <button type="button" key={v || 'all'} className={type === v ? 'on' : ''} onClick={() => setParam('type', v)}>{l}</button>
        ))}
      </div>
      <div className="f-group">
        <h4>Price</h4>
        <div className="f-price">
          <input inputMode="decimal" placeholder="Min K" value={pmin} onChange={(e) => setParam('min', e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Minimum price" />
          <input inputMode="decimal" placeholder="Max K" value={pmax} onChange={(e) => setParam('max', e.target.value.replace(/[^0-9.]/g, ''))} aria-label="Maximum price" />
        </div>
      </div>
      <div className="f-group">
        <label className="f-check"><input type="checkbox" checked={deals} onChange={(e) => setParam('deals', e.target.checked ? '1' : '')} /> Deals and savings</label>
        <label className="f-check"><input type="checkbox" checked={minR} onChange={(e) => setParam('rating', e.target.checked ? '4' : '')} /> 4 stars and up</label>
      </div>
      {active > 0 && <button type="button" className="btn sm" onClick={() => setSp(q ? { q: sp.get('q') } : {}, { replace: true })}>Clear filters</button>}
    </div>
  )

  return (
    <div className="search-page">
      <aside className="search-side hide-mobile">{filters}</aside>
      <div className="search-results">
        <div className="crumbs"><Link to="/">Home</Link><span>{heading}</span></div>
        <div className="results-head">
          <div>
            <h1>{heading}</h1>
            <p className="muted small">{results.length} result{results.length === 1 ? '' : 's'}</p>
          </div>
          <div className="row">
            <button type="button" className="btn sm show-mobile" onClick={() => setSheet(true)}>Filters{active ? ` (${active})` : ''}</button>
            <select className="sort" value={sort} onChange={(e) => setParam('sort', e.target.value === 'featured' ? '' : e.target.value)} aria-label="Sort">
              {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
        </div>
        {deals && <LunchPromo />}
        {results.length === 0 ? (
          <div className="empty-shop">
            <h2>Nothing matches yet</h2>
            <p>Try a different word, or tell us what you want and we will tell you when it comes in.</p>
            <div className="fm-actions" style={{ justifyContent: 'center' }}>
              <Link to={`/find/product${q ? `?q=${encodeURIComponent(q)}` : ''}`} className="btn primary">Find it for me</Link>
              <Link to="/search" className="btn">See all products</Link>
            </div>
          </div>
        ) : (
          <div className="grid-products">{results.map((p) => <OfferingCard key={p.id} p={p} deal={dealFor(data.offersBy, p.id)} />)}</div>
        )}
      </div>
      {sheet && (
        <>
          <div className="sheet-backdrop" onClick={() => setSheet(false)} />
          <div className="sheet" role="dialog" aria-label="Filters">
            <div className="between mb"><h3>Filters</h3><button className="btn sm primary" onClick={() => setSheet(false)}>Show {results.length} result{results.length === 1 ? '' : 's'}</button></div>
            {filters}
          </div>
        </>
      )}
    </div>
  )
}

// ---------- product page ----------
function ProductSeo({ p }) {
  useSeo(productSeo(p))
  // Two records of the same visit, on purpose. track_hit is ours and always
  // works; the Analytics event is for behaviour reporting and only fires when
  // a measurement ID has been configured.
  useEffect(() => {
    if (!p?.id) return
    supabase.rpc('track_hit', { p_kind: 'product_view', p_vendor: p.vendor_id || null, p_product: p.id }).then(() => {}, () => {})
    if (p.offering_type !== 'vehicle') track('product', { product: p.id })
    trackViewItem(p)
  }, [p?.id])
  return null
}

// An approved affiliate browsing the shop gets their link and the promotion kit
// right here, on whatever they are looking at.
function AffiliateBar({ p }) {
  const { role, profile, settings } = useAuth()
  const [open, setOpen] = useState(false)
  const toast = useToast()
  const code = profile?.partner?.code
  if (role !== 'reseller' || !code || !p?.slug) return null
  const link = productShareUrl(window.location.origin, p, role, code)
  const earn = commissionLabel(p, settings)
  const copy = async () => { try { await navigator.clipboard.writeText(link); toast('Your link is copied') } catch { toast('Could not copy', true) } }
  return (
    <div className="aff-bar">
      <div>
        <strong>Your link for this one</strong>
        <span className="tiny">{link.replace(/^https?:\/\//, '')}</span>
      </div>
      <div className="btn-row">
        <span className="aff-earn">You earn {money(earn.perUnit)}</span>
        <button className="btn sm" onClick={copy}>Copy link</button>
        <button className="btn sm primary" onClick={() => setOpen(true)}>Create promotion</button>
      </div>
      {open && <Suspense fallback={null}><PromoKit product={p} offer={null} code={code} settings={settings} onClose={() => setOpen(false)} /></Suspense>}
    </div>
  )
}

export function ProductPage() {
  const DEPARTMENTS = useDepartments()
  const shop = useShopInfo()
  const { role: sharingRole, profile: sharingProfile } = useAuth()
  const { id: idParam, store: storeParam, product: productParam } = useParams()
  const id = productParam || idParam
  const { setStoreRef } = useCart()
  const nav = useNavigate()
  const { add } = useCart()
  const toast = useToast()
  const { data: catalogue } = useCatalogue()
  const [p, setP] = useState(null)
  const [offers, setOffers] = useState([])
  const [reviews, setReviews] = useState([])
  const [img, setImg] = useState(0)
  const [viewer, setViewer] = useState(false)
  const swipe = useRef(null)
  const [qty, setQty] = useState(1)
  const [notify, setNotify] = useState(false)
  const [choices, setChoices] = useState({})
  const [note, setNote] = useState('')

  // Product navigation always begins at the product photograph, not the Q&A
  // position carried over from the previous page on mobile browsers.
  useEffect(() => {
    if (typeof window !== 'undefined') window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
  }, [id, storeParam])

  useEffect(() => {
    setP(null); setImg(0); setQty(1); setChoices({}); setNote('')
    const isUuid = /^[0-9a-f-]{36}$/i.test(id)
    let query = supabase.from('public_products').select('*')
    query = isUuid ? query.eq('id', id) : query.eq('slug', id)
    if (storeParam) query = query.eq('vendor_slug', storeParam)
    query.maybeSingle().then(({ data }) => {
      // A product whose link was changed: its old link still opens it.
      if (!data && !isUuid) {
        supabase.rpc('product_slug_target', { p_slug: id }).then(({ data: to }) => {
          if (to && to !== id) nav(`${storeParam ? `/${storeParam}` : '/p'}/${encodeURIComponent(to)}${window.location.search}${window.location.hash}`, { replace: true })
          else setP(false)
        }, () => setP(false))
        return
      }
      setP(data || false)
      if (!data) return
      if (storeParam && isEntryPage()) setStoreRef(storeParam)
      supabase.from('public_offers').select('*').eq('product_id', data.id).then(({ data: o }) => setOffers((o || []).filter((x) => DEAL_TYPES.includes(x.type) || CONDITION_TYPES.includes(x.type))))
      supabase.from('reviews').select('id,product_rating,comment,customer_name,verified,created_at').eq('product_id', data.id).eq('approved', true).order('created_at', { ascending: false }).limit(10).then(({ data: r }) => setReviews(r || []))
    })
  }, [id, storeParam])

  // A question asked from this page is about this product.
  useEffect(() => {
    setAskContext(p ? { id: p.id, name: p.name, car: p.offering_type === 'vehicle' } : null)
    return () => setAskContext(null)
  }, [p])

  if (p === null) return <Loading />
  if (!p) return <div className="empty-shop"><h2>This product isn't available</h2><p>It may have been removed or sold out.</p><Link to="/search" className="btn">Browse products</Link></div>
  if ((p.offering_type && p.offering_type !== 'product') || Number(p.package_count) > 0 || (p.sales_model && p.sales_model !== 'buy')) return <><OfferingPage p={p} reviews={reviews} /><ProductQuestions product={p} /></>

  const seo = productSeo(p)
  const scheduled = ['made_to_order', 'service'].includes(p.fulfilment)
  const preorder = isAhead(p)
  const onRequest = p.fulfilment === 'request'
  const out = isOut(p)
  const opts = Array.isArray(p.options) ? p.options.filter((o) => o?.name && o?.choices?.length) : []
  const missing = opts.find((o) => !choices[o.name])
  const guard = (fn) => () => { if (missing) return toast(`Choose ${missing.name.toLowerCase()}`, true); fn() }
  const condition = offers.find((o) => o.type === 'payment_plan') || null
  const deals = offers.filter((o) => DEAL_TYPES.includes(o.type))
  const conditions = offers.filter((o) => CONDITION_TYPES.includes(o.type))
  const save = p.normal_price && Number(p.normal_price) > Number(p.price) ? Number(p.normal_price) - Number(p.price) : 0
  const cta = p.fulfilment === 'service' ? 'Book now' : p.fulfilment === 'made_to_order' ? 'Order now' : p.fulfilment === 'salam' ? 'Order ahead' : p.fulfilment === 'wakala' ? 'Ask us to buy it' : 'Buy now'
  const addToCart = guard(() => { add(p, qty, condition, { choices, note }); trackAddToCart(p, qty); toast('Added to cart') })
  const buyNow = guard(() => { add(p, qty, condition, { choices, note }); nav('/cart') })
  const more = (catalogue?.products || []).filter((x) => x.id !== p.id
    && isFood(x.category) === isFood(p.category)
    && (p.vendor_id ? x.vendor_id === p.vendor_id : x.category === p.category)).slice(0, 10)
  const availability = out ? 'Out of stock' : preorder ? AHEAD_TITLE[p.fulfilment] : scheduled ? howText(p) : p.owner_type === 'founder' && p.stock_available <= 5 ? `Only ${p.stock_available} left in stock` : 'In stock'
  const deliveryLine = shop.deliveryIncluded ? 'Free delivery in Lusaka District. Other areas confirmed by phone.' : `Delivery in Lusaka District from ${money(shop.localFee)}. Other areas confirmed by phone.`

  const buyBox = (
    <div className="buybox">
      <Price value={p.price} size="lg" />
      {save > 0 && <div className="bb-save">Was <s>{money(p.normal_price)}</s>. You save {money(save)}</div>}
      <div className={`bb-avail ${out ? 'out' : ''}`}>{availability}</div>
      {preorder && <ul className="bb-points">{aheadPoints(p).map((t) => <li key={t}>{t}</li>)}</ul>}
      {p.fulfilment === 'salam' && p.salam_spec && <div className="bb-line bb-spec"><b>Exactly what you get:</b> {p.salam_spec}</div>}
      {!scheduled && !preorder && !out && <div className={`bb-line ${shop.deliveryIncluded ? 'ok strong' : ''}`}>{deliveryLine}</div>}
      {!preorder && <div className="bb-line">{payLine(p, shop.settings || {})}</div>}
      {p.fulfilment === 'service' && <div className="bb-line">Pick your date{p.time_slots?.length ? ' and time' : ''} at checkout.</div>}
      {p.fulfilment === 'made_to_order' && <div className="bb-line">Choose the date you need it at checkout.</div>}
      {onRequest ? <RequestItem product={p} /> : out ? (
        <button className="btn primary block" onClick={() => setNotify(true)}>Tell me when it's back</button>
      ) : (
        <>
          {p.fulfilment !== 'service' && (
            <div className="qty">
              <span>Quantity</span>
              <div className="qty-ctl">
                <button type="button" aria-label="Fewer" onClick={() => setQty(Math.max(1, qty - 1))}>−</button>
                <span>{qty}</span>
                <button type="button" aria-label="More" onClick={() => setQty(Math.min(p.owner_type === 'founder' && !scheduled ? Math.max(1, p.stock_available) : 99, qty + 1))}>+</button>
              </div>
            </div>
          )}
          <button className="btn primary block" onClick={addToCart}>Add to cart</button>
          <button className="btn buy block" onClick={buyNow}>{cta}</button>
        </>
      )}
      {/* The seller's own branding travels with the poster: their name, their
          mark and where they are, all of which are already public on their
          shop page. */}
      <Suspense fallback={null}>
      <ShareProduct
        product={p}
        store={p.vendor_name ? {
          business_name: p.vendor_name,
          logo_url: p.vendor_logo,
          location: p.vendor_location,
          category: p.vendor_category,
        } : null}
        settings={shop.settings || {}}
        link={productShareUrl(window.location.origin, p, sharingRole, sharingProfile?.partner?.code)}
        className="btn block" label={sharingRole === 'reseller' ? 'Share with your affiliate link' : 'Share this'} />
      </Suspense>
      {p.vendor_slug && <TrustPanel slug={p.vendor_slug} compact />}
      <div className="bb-meta">
        <div><span>Payment</span><span>{p.fulfilment === 'salam' ? 'In full, before the seller orders it' : p.fulfilment === 'request' ? 'Nothing until it is in stock' : 'After we confirm by phone'}</span></div>
        <div><span>{p.offering_type === 'vehicle' && !p.vendor_name ? 'Listed by' : 'Sold by'}</span><span>{p.vendor_name ? <Link to={`/${p.vendor_slug}`}>{p.vendor_name}</Link> : p.offering_type === 'vehicle' ? 'ZaMarket Motors, for the owner' : 'ZaMarket'}</span></div>
      </div>
    </div>
  )

  return (
    <div className="pdp">
      <ProductSeo p={p} />
      <AffiliateBar p={p} />
      <div className="crumbs">
        <Link to="/">Home</Link>
        {storeParam && p.vendor_name ? <Link to={`/${storeParam}`}>{p.vendor_name}</Link> : p.category && <Link to={`/search?cat=${encodeURIComponent(p.category)}`}>{p.category}</Link>}
        <span>{p.name}</span>
      </div>

      <div className="pdp-grid">
        <div className="pdp-gallery">
          {p.images?.length > 1 && (
            <div className="thumbs">
              {p.images.map((src, i) => <button key={i} type="button" className={i === img ? 'on' : ''} onClick={() => setImg(i)} aria-label={`Photo ${i + 1}`}><img src={sized(src)} alt="" /></button>)}
            </div>
          )}
          <div className="main-img">{p.images?.[img]
            ? <>
              <button type="button" className="main-img-open" onClick={() => setViewer(true)} aria-label="Open photo full screen"
                onTouchStart={(e) => { swipe.current = e.touches[0].clientX }}
                onTouchEnd={(e) => { const dx = e.changedTouches[0].clientX - (swipe.current ?? e.changedTouches[0].clientX); swipe.current = null; if (Math.abs(dx) > 50 && p.images.length > 1) { e.preventDefault(); setImg((n) => (n + (dx < 0 ? 1 : -1) + p.images.length) % p.images.length) } }}>
                <img src={sized(p.images[img], 'big')} alt={p.name} /><span className="main-img-hint" aria-hidden>{p.images.length > 1 ? `${img + 1} / ${p.images.length}` : 'Tap to zoom'}</span>
              </button>
              {p.images.length > 1 && <>
                <button type="button" className="main-img-nav prev" onClick={() => setImg((n) => (n - 1 + p.images.length) % p.images.length)} aria-label="Previous photo">‹</button>
                <button type="button" className="main-img-nav next" onClick={() => setImg((n) => (n + 1) % p.images.length)} aria-label="Next photo">›</button>
              </>}
            </>
            : <span className="pc-ph big" aria-hidden>{iconFor(p.category, DEPARTMENTS)}</span>}</div>
          {viewer && <PhotoViewer images={p.images || []} start={img} alt={p.name} onClose={() => setViewer(false)} />}
        </div>

        <div className="pdp-info">
          <h1>{p.name}</h1>
          {p.vendor_name && <Link to={`/${p.vendor_slug}`} className="pdp-store">Visit {p.vendor_name}</Link>}
          {p.rating ? <div className="pdp-rating"><Stars n={p.rating} /><a href="#reviews">{p.review_count} rating{p.review_count === 1 ? '' : 's'}</a></div> : null}
          <hr />
          <div className="pdp-price-inline"><Price value={p.price} size="lg" />{save > 0 && <span className="bb-save">Save {money(save)}</span>}</div>

          {!out && deals.map((o) => <OfferCard key={o.id} offer={o} product={p} onTake={guard(() => { add(p, 1, o, { choices, note }); nav('/cart') })} />)}
          {conditions.map((o) => <div key={o.id} className="offer-note small"><strong>{offerCopy(o, p.name).get}</strong>{o.terms ? <span className="muted">. {o.terms}</span> : ''}</div>)}

          {!out && (opts.length > 0 || p.note_label) && (
            <div className="pdp-options">
              {opts.map((o) => (
                <div key={o.name} className="field">
                  <label>{o.name}{choices[o.name] ? <span className="muted">: {choices[o.name]}</span> : ''}</label>
                  <div className="chips wrap">{o.choices.map((c) => <button key={c} type="button" className={`chip ${choices[o.name] === c ? 'on' : ''}`} onClick={() => setChoices({ ...choices, [o.name]: c })}>{c}</button>)}</div>
                </div>
              ))}
              {p.note_label && (
                <div className="field">
                  <label>{p.note_label} <span className="muted">(optional)</span></label>
                  <input className="input" maxLength={120} value={note} onChange={(e) => setNote(e.target.value)} />
                </div>
              )}
            </div>
          )}

          {p.benefits?.length > 0 && (
            <div className="pdp-section">
              <h3>About this item</h3>
              <ul className="pdp-bullets">{p.benefits.map((b, i) => <li key={i}>{String(b).replace(/^[\s•·▪●*–-]+/, '')}</li>)}</ul>
            </div>
          )}
          <div className="pdp-buy-mobile">{buyBox}</div>
        </div>

        <aside className="pdp-side">{buyBox}</aside>
      </div>

      {p.description && <section className="pdp-section wide"><h2>Description</h2><p className="pdp-desc">{p.description}</p></section>}
      {p.faqs?.length > 0 && (
        <section className="pdp-section wide">
          <h2>Questions and answers</h2>
          {p.faqs.map((f, i) => <div key={i} className="faq"><strong>{f.q}</strong><p>{f.a}</p></div>)}
        </section>
      )}
      <ProductQuestions product={p} />
      <section className="pdp-section wide" id="reviews">
        <h2>Customer reviews</h2>
        {reviews.length === 0 ? <p className="muted">No reviews yet. Bought this? <Link to="/review">Rate your order</Link>.</p> : reviews.map((r) => (
          <div key={r.id} className="review">
            <div className="row"><Stars n={r.product_rating} /><strong>{(r.customer_name || 'Customer').split(' ')[0]}</strong>{r.verified && <span className="badge ok">Verified purchase</span>}</div>
            {r.comment && <p>{r.comment}</p>}
          </div>
        ))}
      </section>
      {more.length > 0 && <Row title={p.vendor_id ? `More from ${p.vendor_name}` : 'You may also like'}>{more.map((x) => <OfferingCard key={x.id} p={x} inStore={!!storeParam} deal={dealFor(catalogue.offersBy, x.id)} />)}</Row>}
      <PageLinks slug={p.slug} />
      {/* The affiliate pitch used to sit here too. A shopper reading a product
          page is not being recruited; the footer carries it. */}

      {!out && (
        <div className="mobile-buybar">
          <Price value={p.price} />
          {onRequest
            ? <button className="btn buy" onClick={() => { window.dispatchEvent(new Event('zm-request')); document.getElementById('request')?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }}>Request this item</button>
            : <><button className="btn primary" onClick={addToCart}>Add to cart</button><button className="btn buy" onClick={buyNow}>{cta}</button></>}
        </div>
      )}
      {notify && <NotifyModal product={p} onClose={() => setNotify(false)} />}
    </div>
  )
}

function OfferCard({ offer: o, product, onTake }) {
  const copy = offerCopy(o, product.name)
  const ends = useCountdown(o.end_at)
  const save = Number(o.normal_value) - Number(o.deal_price)
  const perUnit = o.units > 1 ? Number(o.deal_price) / o.units : null
  return (
    <div className="offer-card">
      <div className="between" style={{ alignItems: 'flex-start' }}>
        <div className="offer-name">{o.name}</div>
        {ends && <span className="offer-ends">{ends}</span>}
      </div>
      <div className="small">{copy.get}</div>
      {copy.bonus && <div className="offer-bonus">+ {copy.bonus}</div>}
      <div className="offer-price"><Price value={o.deal_price} />{save > 0 && <s className="muted small">{money(o.normal_value)}</s>}</div>
      <div className="row small">
        {save > 0 && <span className="save">You save {money(save)}</span>}
        {perUnit && <span className="muted">{money(perUnit)} each</span>}
      </div>
      {o.remaining != null && <div className="tiny warn strong">Only {o.remaining} left at this price</div>}
      {o.terms && <div className="tiny muted">{o.terms}</div>}
      <button className="btn buy block" onClick={onTake}>Take this offer</button>
    </div>
  )
}

function NotifyModal({ product, onClose }) {
  const toast = useToast()
  const [f, setF] = useState({ customer_name: '', phone: '', quantity: 1, location: '' })
  const submit = async (e) => {
    e.preventDefault()
    const { error } = await supabase.from('stock_requests').insert({ ...f, product_id: product.id, quantity: Number(f.quantity) || 1 })
    if (error) return toast(error.message, true)
    toast("We'll let you know when it's back")
    onClose()
  }
  return (
    <Modal title="Tell me when it's back" onClose={onClose}>
      <form onSubmit={submit} className="stack">
        <Field label="Your name"><Input value={f.customer_name} onChange={(v) => setF({ ...f, customer_name: v })} required /></Field>
        <Field label="Phone"><Input value={f.phone} onChange={(v) => setF({ ...f, phone: v })} type="tel" required /></Field>
        <div className="grid-2">
          <Field label="How many"><Input value={f.quantity} onChange={(v) => setF({ ...f, quantity: v })} type="number" min="1" /></Field>
          <Field label="Area"><Input value={f.location} onChange={(v) => setF({ ...f, location: v })} /></Field>
        </div>
        <button className="btn primary block">Send request</button>
      </form>
    </Modal>
  )
}

// ---------- seller store ----------
export function StorePage() {
  const { store: slug, id: legacyId } = useParams()
  const { setStoreRef } = useCart()
  const { settings, role: sharingRole, profile: sharingProfile } = useAuth()
  const nav = useNavigate()
  const [store, setStore] = useState(null)
  const [products, setProducts] = useState(null)
  const [offersBy, setOffersBy] = useState({})
  // The seller's own sections, in the order they arranged them.
  const [sections, setSections] = useState([])
  useEffect(() => {
    let live = true
    setStore(null); setProducts(null)
    const q1 = supabase.from('public_vendors').select('*')
    ;(slug ? q1.eq('slug', slug) : q1.eq('id', legacyId)).maybeSingle().then(async ({ data }) => {
      if (!live) return
      // Not a shop: zamarket.shop/<name> can be an affiliate's short link.
      if (!data && slug) {
        const { data: affiliate } = await supabase.rpc('affiliate_link_ok', { p_code: slug }).then((r) => r, () => ({}))
        if (!live) return
        if (affiliate === true) return nav(`/r/${encodeURIComponent(slug.toLowerCase())}${window.location.search}`, { replace: true })
      }
      if (slug) trackVisit(`/${slug}`, true)
      setStore(data || false)
      if (!data) return setProducts([])
      if (legacyId) return nav(`/${data.slug}`, { replace: true })
      if (isEntryPage()) setStoreRef(data.slug)
      supabase.from('public_products').select('*').eq('vendor_id', data.id).order('category').order('name').then(({ data: rows }) => setProducts(rows || []))
      supabase.from('store_sections').select('id,name,sort').eq('vendor_id', data.id).order('sort')
        .then(({ data: rows }) => setSections(rows || []))
    })
    supabase.from('public_offers').select('id,product_id,type,name').then(({ data }) => {
      const m = {}; for (const x of data || []) (m[x.product_id] = m[x.product_id] || []).push(x); setOffersBy(m)
    })
    return () => { live = false }
  }, [slug, legacyId])
  useSeoStore(store)
  useEffect(() => { if (store?.id) supabase.rpc('track_hit', { p_kind: 'store_view', p_vendor: store.id }) }, [store?.id])
  if (store === null || products === null) return <Loading shape="cards" />
  if (!store) return <div className="empty-shop"><h2>We couldn't find that page</h2><p>Check the link, or browse the marketplace.</p><div className="hero-actions"><Link to="/" className="btn primary">Go to ZaMarket</Link><Link to="/sellers" className="btn">See all sellers</Link></div></div>
  // A shop is laid out by what it sells: cars like a dealership, courses like a college,
  // everything else by department.
  const SECTIONS = [
    ['vehicle', 'Vehicles for sale'],
    ['course', 'Courses and training'],
    ['class', 'Classes'],
    ['event', 'Events'],
    ['service', 'Services'],
  ]
  const byKind = products.reduce((m, p) => { const k = p.offering_type || 'product'; (m[k] = m[k] || []).push(p); return m }, {})
  const special = SECTIONS.filter(([k]) => byKind[k]?.length)
  const plain = [...(byKind.product || []), ...(byKind.other || [])]
  const sectionName = (p) => sections.find((x) => x.id === p.section_id)?.name
  const groups = plain.reduce((m, p) => {
    const k = sectionName(p) || p.category || (sections.length ? 'Other products' : 'Products')
    ;(m[k] = m[k] || []).push(p)
    return m
  }, {})
  // Keep the seller's chosen order, with anything unfiled last.
  const groupOrder = Object.keys(groups).sort((a, b) => {
    const ia = sections.findIndex((x) => x.name === a)
    const ib = sections.findIndex((x) => x.name === b)
    return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib)
  })
  // what the vendor chose to put first; if they chose none, the best reviewed
  const picked = products.filter((p) => p.featured_in_store)
  const featured = picked.length
    ? picked.slice(0, 6)
    : [...products].sort((a, b) => (b.rating || 0) - (a.rating || 0) || (b.review_count || 0) - (a.review_count || 0)).slice(0, products.length > 6 ? 4 : 0)
  const verified = settings?.verification_on === 'on' && store.trust_level === 'verified'
  return (
    <VendorStorefront
      store={store}
      products={products}
      featured={featured}
      groups={groups}
      groupOrder={groupOrder}
      verified={verified}
      share={<Suspense fallback={null}><ShareStore store={store} products={products} sections={sections} link={storeShareUrl(window.location.origin, store.slug, sharingRole, sharingProfile?.partner?.code)} className="btn" label={sharingRole === 'reseller' ? 'Share with your affiliate link' : 'Share this shop'} /></Suspense>}
      renderProduct={(p) => <OfferingCard p={p} deal={dealFor(offersBy, p.id)} inStore={store.slug} />}
      highlights={<OfferHighlights vendorId={store.id} store={store} />}
      special={<>{special.map(([kind, title]) => (
        <section key={kind} className="zsv-section" id={anchorFor(title)} aria-label={title}>
          <div className="zsv-title"><h2>{title}</h2><span className="zsv-count">{byKind[kind].length}</span></div>
          <div className={kind === 'vehicle' ? 'vx-grid' : 'zsv-grid'}>
            {byKind[kind].map((p) => (kind === 'vehicle'
              ? <VehicleCard key={p.id} p={{ ...p, vendor_name: p.vendor_name || store.business_name }} />
              : <OfferingCard key={p.id} p={p} deal={dealFor(offersBy, p.id)} inStore={store.slug} />))}
          </div>
        </section>
      ))}</>}
    />
  )
}
