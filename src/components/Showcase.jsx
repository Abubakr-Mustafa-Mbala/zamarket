import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'

// Real product photos from the marketplace as a whole: one per seller where
// possible, so the opening shows ZaMarket, never one shop. Nothing is made up;
// with no photos yet, nothing is shown.
export function pickMosaic(products = [], n = 4) {
  const withPhoto = (Array.isArray(products) ? products : []).filter((p) => Array.isArray(p?.images) && p.images[0])
  const out = []
  const seller = (p) => p.vendor_id || p.vendor_name || p.id
  const kind = (p) => (p.offering_type === 'vehicle' ? 'vehicle' : p.category || p.offering_type || 'other')
  // First pass: a different seller AND a different kind of thing each time,
  // so the opening shows the range (a car, a cake, clothes…), not four cars.
  // Then relax: different sellers, then anything left.
  const passes = [
    (p) => !out.some((q) => seller(q) === seller(p) || kind(q) === kind(p)),
    (p) => !out.some((q) => seller(q) === seller(p)),
    (p) => !out.includes(p),
  ]
  for (const ok of passes) {
    for (const p of withPhoto) {
      if (out.length === n) return out
      if (!out.includes(p) && ok(p)) out.push(p)
    }
  }
  return out
}

// For pages that do not already have the catalogue (the sign-in page).
export function useShowcase() {
  const [photos, setPhotos] = useState([])
  useEffect(() => {
    let alive = true
    supabase.from('public_products').select('id,slug,name,images,vendor_id,vendor_name')
      .order('created_at', { ascending: false }).limit(40)
      .then(({ data }) => { if (alive) setPhotos(pickMosaic(data)) })
      .catch(() => {})
    return () => { alive = false }
  }, [])
  return photos
}

function Mosaic({ photos, link = true }) {
  return (
    <div className={`mosaic n${photos.length}`}>
      {photos.map((p) => link
        ? <Link key={p.id || p.slug} to={`/p/${p.slug}`} className="mosaic-tile" aria-label={p.name}><img src={p.images[0]} alt="" loading="eager" /></Link>
        : <span key={p.id || p.slug} className="mosaic-tile"><img src={p.images[0]} alt="" /></span>)}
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
        <p>Cars and goods from businesses across Lusaka. Order online and we call you to confirm before any money moves.</p>
        <div className="home-hero-ctas">
          <Link to="/search" className="btn primary">Shop all</Link>
          <Link to="/motors" className="btn">Browse cars</Link>
        </div>
      </div>
      {photos?.length > 0 && <Mosaic photos={photos} />}
    </section>
  )
}
