import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'

// "Where is…?": one box at the top of the workspace that finds any tool by
// name or by what it is for (leads, coupon, blog, delivery fee…). Typing
// "/" or Ctrl+K jumps to it; Enter opens the first match.
const MARKETING = [
  ['', 'Marketing overview', 'marketing growth home all tools'],
  ['growth', 'Growth plan', 'growth plan goals'],
  ['today', 'Today’s tasks', 'tasks to do today follow up'],
  ['leads', 'Leads', 'leads prospects contacts follow up interested people applications checkout'],
  ['briefing', 'Briefing and results', 'daily briefing report results revenue attribution earnings roi cost per sale which engine conversions goal machine'],
  ['inquiries', 'Inquiries', 'inquiries enquiries leads per day whatsapp taps google ads facebook ads cost per inquiry who to call instagram posts reach views'],
  ['seo-engine', 'SEO and backlinks', 'seo google search console keywords landing pages backlinks links sitemap indexing organic ranking audit'],
  ['abm', 'Business accounts (ABM)', 'abm account based marketing businesses offices companies icp ideal customer profile lunch offices outreach b2b'],
  ['discovery', 'Lead discovery (find buyers)', 'lead generation discovery machine find buyers campaigns prospecting opportunities search posts facebook paste csv'],
  ['wanted', 'Buyer requests (Find my car)', 'find my car find my product wanted buyer requests demand sourcing matches looking for'],
  ['coupons', 'Coupons', 'coupon discount code promo voucher'],
  ['blog', 'Blog (Journal)', 'blog journal article write post seo'],
  ['giveaways', 'Giveaways', 'giveaway prize draw competition spin wheel'],
  ['campaigns', 'Campaigns', 'campaign ads facebook tracking link'],
  ['launch', 'Campaign launchpad', 'launch campaign ad'],
  ['content', 'Content', 'content posts what to post instagram tiktok facebook social media'],
  ['magnets', 'Lead magnets', 'lead magnet free offer guide checklist'],
  ['referrals', 'Referrals', 'referral invite friends'],
  ['requests', 'Vendor requests', 'seller requests marketing help'],
  ['spend', 'Ad spend', 'ad spend money ads budget cost'],
  ['funnels', 'Funnels', 'funnel conversion journey'],
  ['front-page', 'Front page', 'front page home page products first pick'],
  ['featured', 'Homepage hero', 'hero banner homepage top'],
  ['proof', 'Proof library', 'proof testimonials screenshots trust'],
  ['creatives', 'Creative record', 'creative adverts designs record'],
  ['seo', 'Search (SEO)', 'seo google search ranking sitemap'],
  ['coverage', 'Product coverage', 'coverage products missing photos'],
  ['start', 'Start here', 'start guide how to'],
].map(([s, label, words]) => ({ to: `/admin/marketing${s ? `/${s}` : ''}`, label, words, where: 'Marketing & Growth' }))

const EXTRA_WORDS = {
  '/admin/orders': 'orders sales buy customer order receipt',
  '/admin/deals': 'enquiries car buyers deals vehicle viewing',
  '/admin/products': 'products items list add edit price photos',
  '/admin/vehicles': 'vehicles cars motors listing',
  '/admin/traffic': 'visitors traffic analytics views funnel stats',
  '/admin/videos': 'video maker reels tiktok voice',
  '/admin/lunch': 'lunch plans meals weekly menu cook',
  '/admin/studio': 'creative studio posters design flyer',
  '/admin/customers': 'customers buyers people',
  '/admin/deliveries': 'deliveries delivery rider trips',
  '/admin/find-customers': 'find customers prospects outreach',
  '/admin/offers': 'offers deals bundles upsell',
  '/admin/resellers': 'affiliates resellers approve applications commission',
  '/admin/affiliate-recruiting': 'affiliate recruitment recruit flyer',
  '/admin/vendors': 'vendors sellers shops approve',
  '/admin/reviews': 'reviews ratings',
  '/admin/earnings': 'earnings profit income',
  '/admin/money-check': 'check the money cash balance',
  '/admin/finance': 'finance payouts owed money vendors',
  '/admin/delivery-fund': 'delivery fund fuel trips',
  '/admin/settings': 'settings whatsapp email alerts fees commission delivery fee company details',
  '/admin/team': 'team staff users',
  '/admin/recovery': 'account recovery login',
  '/admin/inventory': 'inventory stock',
  '/admin/add-stock': 'bought goods stock purchase',
}

export default function AdminSearch({ nav = [] }) {
  const go = useNavigate()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const box = useRef(null)
  const all = useMemo(() => [
    ...nav.filter((n) => n.to).map((n) => ({ to: n.to, label: n.label, words: EXTRA_WORDS[n.to] || '', where: '' })),
    ...MARKETING,
  ], [nav])
  const hits = useMemo(() => {
    const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean)
    if (!words.length) return []
    return all.map((x) => {
      const hay = `${x.label} ${x.words}`.toLowerCase()
      if (!words.every((w) => hay.includes(w))) return null
      const score = (x.label.toLowerCase().startsWith(words[0]) ? 0 : x.label.toLowerCase().includes(words[0]) ? 1 : 2)
      return { ...x, score }
    }).filter(Boolean).sort((a, b) => a.score - b.score).slice(0, 8)
  }, [q, all])
  useEffect(() => {
    const key = (e) => {
      const typing = /input|textarea|select/i.test(e.target?.tagName || '') || e.target?.isContentEditable
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); box.current?.focus(); setOpen(true) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const pick = (x) => { if (!x) return; go(x.to); setQ(''); setOpen(false); box.current?.blur() }
  return (
    <div className="admin-search" role="search">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" /><path d="m20 20-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      <input ref={box} value={q} placeholder="Find a tool: leads, coupon, blog…" aria-label="Find a tool"
        onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true) }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(n + 1, hits.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(n - 1, 0)) }
          else if (e.key === 'Enter') { e.preventDefault(); pick(hits[at]) }
          else if (e.key === 'Escape') { setQ(''); setOpen(false); e.currentTarget.blur() }
        }} />
      {open && q.trim() && (
        <ul className="admin-search-list" role="listbox">
          {hits.length ? hits.map((x, i) => (
            <li key={x.to + x.label} role="option" aria-selected={i === at}>
              <button type="button" className={i === at ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(x)}>
                <strong>{x.label}</strong>{x.where && <span>{x.where}</span>}
              </button>
            </li>
          )) : <li className="none">Nothing called that. Try another word.</li>}
        </ul>
      )}
    </div>
  )
}
