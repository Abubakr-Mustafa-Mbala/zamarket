import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { sized } from '../lib/img'
import { money } from '../lib/format'
import { Icon } from '../lib/icons'

// Real product photos from the marketplace as a whole: one per seller where
// possible, so the opening shows ZaMarket, never one shop. Nothing is made up;
// with no photos yet, nothing is shown.
// The slugs the founder chose in Settings → Home page (product links,
// separated by commas or new lines).
export function chosenSlugs(setting) {
  return String(setting || '').split(/[\s,]+/).map((x) => {
    const m = x.match(/\/p\/([^/?#\s]+)/)
    return decodeURIComponent(m ? m[1] : x).trim()
  }).filter(Boolean)
}

const isFood = (p) => /food|cake|lunch|meal|bak/i.test(`${p.category || ''} ${p.vendor_category || ''}`)

export function pickMosaic(products = [], n = 3, chosen = []) {
  const all = (Array.isArray(products) ? products : []).filter((p) => Array.isArray(p?.images) && p.images[0])
  const out = []
  // 1. Exactly what the founder chose, in that order.
  for (const slug of chosen) {
    const p = all.find((x) => x.slug === slug)
    if (p && !out.includes(p)) out.push(p)
    if (out.length === n) return out
  }
  const seller = (p) => p.vendor_id || p.vendor_name || p.id
  const kind = (p) => (p.offering_type === 'vehicle' ? 'vehicle' : p.category || p.offering_type || 'other')
  // 2. Otherwise the site chooses: a different seller and a different kind of
  //    thing each time. Food photos only if nothing else is left: a phone
  //    photo of food rarely looks as good at this size as a car or a product.
  const nonFood = all.filter((p) => !isFood(p))
  const passes = [
    [nonFood, (p) => !out.some((q) => seller(q) === seller(p) || kind(q) === kind(p))],
    [nonFood, (p) => !out.some((q) => seller(q) === seller(p))],
    [nonFood, () => true],
    [all, () => true],
  ]
  for (const [list, ok] of passes) {
    for (const p of list) {
      if (out.length === n) return out
      if (!out.includes(p) && ok(p)) out.push(p)
    }
  }
  return out
}

// For pages that do not already have the catalogue (the sign-in page).
export function useShowcase(chosen = []) {
  const [photos, setPhotos] = useState([])
  const key = chosen.join(',')
  useEffect(() => {
    let alive = true
    supabase.from('public_products').select('id,slug,name,images,category,offering_type,vendor_id,vendor_name')
      .order('created_at', { ascending: false }).limit(60)
      .then(({ data }) => { if (alive) setPhotos(pickMosaic(data, 4, key ? key.split(',') : [])) })
      .catch(() => {})
    return () => { alive = false }
  }, [key])
  return photos
}

function Mosaic({ photos, link = true }) {
  return (
    <div className={`mosaic n${photos.length}`}>
      {photos.map((p) => link
        ? (
          // On the home page each photo says what it is and what it costs,
          // so a visitor doesn't have to open it to find out.
          <Link key={p.id || p.slug} to={`/p/${p.slug}`} className="mosaic-tile has-cap"
            aria-label={Number(p.price) > 0 ? `${p.name}, ${money(p.price)}` : p.name}>
            <img src={sized(p.images[0])} alt="" loading="eager" />
            <span className="mosaic-cap" aria-hidden="true">
              <span className="mosaic-name">{p.name}</span>
              {Number(p.price) > 0 && <span className="mosaic-price">{money(p.price)}</span>}
            </span>
          </Link>
        )
        : <span key={p.id || p.slug} className="mosaic-tile"><img src={sized(p.images[0])} alt="" /></span>)}
    </div>
  )
}

// Beside the sign-in form.
export function ShowcasePanel({ photos }) {
  if (!photos?.length) return <aside className="auth-photo empty" aria-hidden="true" />
  return (
    <aside className="auth-photo">
      <Mosaic photos={photos} link={false} />
      <div className="auth-photo-caption">
        <strong>From businesses across Lusaka</strong>
        <span>One account for everything on ZaMarket.</span>
      </div>
    </aside>
  )
}

// The opening of the home page: what ZaMarket is, and what is in it.
export function HomeHero({ photos }) {
  return (
    <section className="home-hero" aria-label="ZaMarket">
      <div className="home-hero-copy">
        <h1>Lusaka's local marketplace</h1>
        <p>Cars and goods from businesses across Lusaka.</p>
        <div className="home-hero-ctas">
          <Link to="/search" className="btn primary">Shop all</Link>
          <Link to="/motors" className="btn">Browse cars</Link>
        </div>
        {/* How buying works, said where a first-time visitor reads it. The
            same three points the trust line at the bottom of the page makes. */}
        <ul className="home-hero-facts">
          <li><Icon.check /> We call to confirm before you pay</li>
          <li><Icon.check /> Delivered by ZaMarket</li>
          <li><Icon.check /> Help if something goes wrong</li>
        </ul>
      </div>
      {photos?.length > 0 && <Mosaic photos={photos} />}
    </section>
  )
}
