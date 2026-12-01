import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useSeo } from '../../lib/seo'
import { Loading } from '../../components/ui'
import VehicleCard from '../../components/vehicle/VehicleCard'
import OfferingCard from '../../components/OfferingCard'
import '../../motors.css'

// A landing page for something people search for ("Toyota Fortuner for sale
// in Zambia", "Cars under K500,000"). Only published after the team reviewed
// it, only real listings on it, and when nothing fits right now the page says
// so and offers Find my car instead of pretending.
export default function Landing() {
  const { slug } = useParams()
  const [page, setPage] = useState(undefined)
  const [items, setItems] = useState([])
  useEffect(() => {
    let alive = true
    setPage(undefined)
    supabase.rpc('landing_page', { p_slug: slug }).then(async ({ data }) => {
      if (!alive) return
      if (!data) { setPage(null); return }
      const slugs = (data.items || []).map((x) => x.slug)
      const rows = slugs.length ? (await supabase.from('public_products').select('*').in('slug', slugs)).data || [] : []
      if (!alive) return
      setItems(slugs.map((s) => rows.find((r) => r.slug === s)).filter(Boolean))
      setPage(data)
    }, () => alive && setPage(null))
    return () => { alive = false }
  }, [slug])
  useSeo(page ? { title: page.title, description: page.description, noIndex: (page.items || []).length === 0 } : { title: 'ZaMarket', noIndex: page === null })

  if (page === undefined) return <Loading />
  if (page === null) {
    return (
      <div className="fm"><div className="fm-head"><h1>This page is not available</h1>
        <p>It may have been taken down. <Link to="/motors">See all vehicles</Link> or <Link to="/find/car">tell us what you want</Link>.</p></div></div>
    )
  }
  const cars = page.kind === 'cars'
  const f = page.filter || {}
  const find = cars ? `/find/car?${new URLSearchParams(Object.fromEntries(Object.entries({ make: f.make, model: f.model, body: f.body, budget: f.max_price }).filter(([, v]) => v))).toString()}` : `/find/product?q=${encodeURIComponent(page.h1)}`
  return (
    <div className="lp">
      <nav className="lp-crumbs small" aria-label="Breadcrumb"><Link to="/">ZaMarket</Link> › <Link to={cars ? '/motors' : '/categories'}>{cars ? 'Motors' : 'Shop'}</Link> › <span>{page.h1}</span></nav>
      <h1>{page.h1}</h1>
      {page.intro && <p className="lp-intro">{page.intro}</p>}
      <p className="small muted">{items.length ? `${items.length} live listing${items.length > 1 ? 's' : ''}, checked today.` : 'Nothing that fits is listed right now.'}</p>
      {items.length > 0
        ? <div className={cars ? 'vx-grid' : 'home-product-grid'}>{items.map((p) => (cars ? <VehicleCard key={p.id} p={p} /> : <OfferingCard key={p.id} p={p} />))}</div>
        : null}
      <Link className="fm-ask" to={find}>
        <span><b>{items.length ? 'Not quite right?' : 'We can look for one for you'}</b>
          <span>Tell us what you want and your budget. We tell you the moment a match is listed.</span></span>
        <span className="btn primary">{cars ? 'Find my car' : 'Find it for me'}</span>
      </Link>
      {(page.faq || []).length > 0 && (
        <section className="lp-faq"><h2>Questions</h2>
          {page.faq.map((x, i) => <details key={i}><summary>{x.q}</summary><p>{x.a}</p></details>)}
        </section>
      )}
      {(page.related || []).length > 0 && (
        <section className="lp-related"><h2>Also on ZaMarket</h2>
          <div className="sr-kinds">{page.related.map((r) => <Link key={r.slug} className="lp-chip" to={`/${cars ? 'cars' : 'buy'}/${r.slug}`}>{r.h1}</Link>)}</div>
        </section>
      )}
    </div>
  )
}
