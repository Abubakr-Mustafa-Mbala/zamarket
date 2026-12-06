import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'

// One real photo of what ZaMarket sells, with a short caption. Used beside
// the sign-in form and at the top of the home page. It prefers the newest
// published lunch plan (Halima's food), then a recent product photo. Nothing
// is made up: if there is no photo yet, nothing is shown.
export function useShowcase() {
  const [item, setItem] = useState(null)
  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const { data: deals } = await supabase.from('meal_deals')
          .select('slug,title,tagline,cover_url').eq('status', 'published')
          .not('cover_url', 'is', null).order('created_at', { ascending: false }).limit(1)
        const d = Array.isArray(deals) ? deals[0] : null
        if (d?.cover_url) {
          if (alive) setItem({ img: d.cover_url, kicker: 'Lunch at work', title: d.title, text: d.tagline || 'Homemade lunch, delivered to offices across Lusaka.', to: `/lunch/${d.slug}`, cta: "See this week's menu" })
          return
        }
        const { data: ps } = await supabase.from('public_products')
          .select('slug,name,images').order('created_at', { ascending: false }).limit(12)
        const p = (Array.isArray(ps) ? ps : []).find((x) => Array.isArray(x.images) && x.images[0])
        if (p && alive) setItem({ img: p.images[0], kicker: 'New on ZaMarket', title: p.name, text: 'From a business in Lusaka.', to: `/p/${p.slug}`, cta: 'Have a look' })
      } catch { /* no photo: the page simply shows without it */ }
    }
    load()
    return () => { alive = false }
  }, [])
  return item
}

// The full-height photo beside the sign-in form.
export function ShowcasePanel({ item }) {
  if (!item) return <aside className="auth-photo empty" aria-hidden="true" />
  return (
    <aside className="auth-photo">
      <img src={item.img} alt="" />
      <div className="auth-photo-caption">
        <small>{item.kicker}</small>
        <strong>{item.title}</strong>
        <span>{item.text}</span>
      </div>
    </aside>
  )
}

// The wide photo that opens the home page.
export function HomeHero({ item }) {
  if (!item) return null
  return (
    <section className="home-hero" aria-label={item.title}>
      <img src={item.img} alt="" />
      <div className="home-hero-copy">
        <small>{item.kicker}</small>
        <h1>{item.title}</h1>
        <p>{item.text}</p>
        <Link to={item.to} className="home-hero-btn">{item.cta}</Link>
      </div>
    </section>
  )
}
