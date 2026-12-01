import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'

// Where this listing belongs on ZaMarket: the landing pages it appears on,
// its department, and its seller's shop. The same links search engines read
// in the first HTML, so people and crawlers can move around the marketplace.
export default function PageLinks({ slug, title = 'Browse more on ZaMarket' }) {
  const [links, setLinks] = useState([])
  useEffect(() => {
    let alive = true
    setLinks([])
    if (!slug) return undefined
    supabase.rpc('page_links', { p_slug: slug }).then(({ data }) => {
      if (alive && Array.isArray(data)) setLinks(data.filter((l) => l.type !== 'product' && typeof l.url === 'string' && l.url.startsWith('/')))
    }, () => {})
    return () => { alive = false }
  }, [slug])
  if (!links.length) return null
  return (
    <nav className="pdp-section wide page-links" aria-label={title}>
      <h2>{title}</h2>
      <div className="sr-kinds">{links.map((l) => <Link key={l.url} className="lp-chip" to={l.url}>{l.label}</Link>)}</div>
    </nav>
  )
}
