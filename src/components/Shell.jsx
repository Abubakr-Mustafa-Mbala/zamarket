import VideoJobsChip from './VideoJobsChip'
import { useState, useEffect, useRef, Suspense, lazy } from 'react'
import { NavLink, Outlet, Link, useLocation, Navigate, useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { Loading } from './ui'
import ErrorBoundary from './ErrorBoundary'
import ActionBell from './ActionBell'
import AdminSearch from './AdminSearch'
import Icon from '../lib/icons'
import BrandMark from './BrandMark'
import '../work-theme.css'

const ManagerSign = lazy(() => import('../pages/admin/ManagerSign'))

const I = {
  home: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 11 12 3l9 8v10H3z" /></svg>,
  box: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 8 12 3 3 8l9 5 9-5zM3 8v8l9 5 9-5V8" /></svg>,
  cart: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M3 4h2l2 12h11l2-8H6" /><circle cx="9" cy="20" r="1.5" /><circle cx="17" cy="20" r="1.5" /></svg>,
  coins: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><ellipse cx="12" cy="6" rx="8" ry="3" /><path d="M4 6v6c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6" /></svg>,
  more: <svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>,
}

// Kept for links that were simple-mode hidden before the menu had its own flags.
const SIMPLE_HIDES = ['/admin/simulator', '/admin/suppliers', '/admin/reports']

// Simple mode is the everyday work only, about fifteen links. Everything else
// is one switch away (Advanced) and always findable with the search box.
const STAFF_NAV = [
  { group: 'Today' },
  { to: '/admin', label: 'Overview', end: true },
  { group: 'Sell' },
  { to: '/admin/orders', label: 'Orders' },
  { to: '/admin/lunch', label: 'Lunch plans' },
  { to: '/admin/deals', label: 'Car enquiries' },
  { to: '/admin/item-requests', label: 'Item requests' },
  { to: '/admin/deliveries', label: 'Deliveries' },
  { to: '/admin/marketing/questions', label: 'Questions' },
  { group: 'Catalogue' },
  { to: '/admin/products', label: 'Products' },
  { to: '/admin/vehicles', label: 'Cars' },
  { to: '/admin/marketing/front-page', label: 'Front page' },
  { to: '/admin/reviews', label: 'Reviews', advanced: true },
  { group: 'People' },
  { to: '/admin/marketing/partners', label: 'Applications' },
  { to: '/admin/resellers', label: 'Affiliates' },
  { to: '/admin/vendors', label: 'Sellers' },
  { to: '/admin/customers', label: 'Customers' },
  { to: '/admin/marketing/leads', label: 'Leads' },
  { group: 'Promote' },
  { to: '/admin/videos', label: 'Video maker' },
  { to: '/admin/posters', label: 'Poster maker' },
  { to: '/admin/studio', label: 'Price lists and studio' },
  { to: '/admin/marketing/blog', label: 'Journal' },
  { to: '/admin/traffic', label: 'Visitors' },
  { to: '/admin/marketing', label: 'Marketing', advanced: true },
  { to: '/admin/marketing/calls', label: 'Today\'s calls', advanced: true },
  { to: '/admin/marketing/car-posts', label: 'Car posts', advanced: true },
  { to: '/admin/find-customers', label: 'Find customers', advanced: true },
  { to: '/admin/offers', label: 'Offers', advanced: true },
  { to: '/admin/affiliate-recruiting', label: 'Affiliate recruitment', advanced: true },
  { group: 'Money' },
  { to: '/admin/finance', label: 'Pay people and finance' },
  { to: '/admin/earnings', label: 'Earnings' },
  { to: '/admin/money', label: 'Money overview' },
  { to: '/admin/delivery-fund', label: 'Delivery fund', advanced: true },
  { to: '/admin/money-check', label: 'Check the money', advanced: true },
  { to: '/admin/reports', label: 'Reports', advanced: true },
  { group: 'Stock' },
  { to: '/admin/add-stock', label: 'I bought goods', advanced: true },
  { to: '/admin/inventory', label: 'Inventory', advanced: true },
  { to: '/admin/stock-count', label: 'Count the stock', advanced: true },
  { to: '/admin/purchases', label: 'Purchases', advanced: true },
  { to: '/admin/suppliers', label: 'Suppliers', advanced: true },
  { to: '/admin/simulator', label: 'Should I buy?', advanced: true },
  { group: 'Setup', founder: true },
  { to: '/admin/settings', label: 'Settings', founder: true },
  { to: '/admin/team', label: 'Team', founder: true, advanced: true },
  { to: '/admin/recovery', label: 'Account recovery', founder: true, advanced: true },
  { to: '/admin/audit', label: 'Audit log', founder: true, advanced: true },
]

const RESELLER_NAV = [
  { to: '/sell', label: 'Dashboard', end: true },
  { to: '/sell/products', label: 'Promote products' },
  { to: '/sell/vehicles', label: 'Vehicles' },
  { to: '/sell/find-customers', label: 'Promotion studio' },
  { to: '/sell/videos', label: 'Video maker' },
  { to: '/sell/earnings', label: 'My earnings' },
  { to: '/sell/training', label: 'Academy' },
  { to: '/sell/commissions', label: 'Commissions' },
]

const VENDOR_NAV = [
  { to: '/vendor', label: 'Overview', end: true },
  { to: '/vendor/shopfront', label: 'My shopfront' },
  { to: '/vendor/products', label: 'My products' },
  { to: '/vendor/vehicles', label: 'My vehicles' },
  { to: '/vendor/lunch', label: 'Lunch plans' },
  { to: '/vendor/studio', label: 'Creative Studio' },
  { to: '/vendor/orders', label: 'Orders' },
  { to: '/vendor/item-requests', label: 'Item requests' },
  { to: '/vendor/earnings', label: 'My earnings' },
  { to: '/vendor/payouts', label: 'Payouts' },
  { to: '/vendor/coupons', label: 'Coupons' },
  { to: '/vendor/marketing', label: 'Share and advertise' },
]

// The Marketing manager's workspace, grouped by the job: what needs doing
// today, customers, content, listings, partners, results. Money going out
// (spend, budgets, coupons, commissions) is not here: it stays with the founder.
const MARKETING_NAV = [
  { group: 'Start' },
  { to: '/admin', label: 'Today', end: true },
  { to: '/admin/marketing/day', label: 'My day' },
  { to: '/admin/marketing/role', label: 'Your role and pay' },
  { to: '/admin/marketing', label: 'Overview', end: true },
  { group: 'Every day' },
  { to: '/admin/marketing/calls', label: 'Today\'s calls' },
  { to: '/admin/marketing/car-posts', label: 'Car posts' },
  { to: '/admin/marketing/inquiries', label: 'Inquiries' },
  { to: '/admin/marketing/today', label: 'Today\'s tasks' },
  { to: '/admin/marketing/wanted', label: 'Buyer requests' },
  { to: '/admin/marketing/leads', label: 'Leads' },
  { group: 'Content' },
  { to: '/admin/videos', label: 'Video maker' },
  { to: '/admin/posters', label: 'Poster maker' },
  { to: '/admin/studio', label: 'Creative studio' },
  { to: '/admin/marketing/content', label: 'Content plan' },
  { to: '/admin/marketing/blog', label: 'Blog & guides' },
  { to: '/admin/marketing/campaigns', label: 'Campaigns' },
  { to: '/admin/marketing/launch', label: 'Campaign launchpad' },
  { group: 'Listings' },
  { to: '/admin/products', label: 'Products' },
  { to: '/admin/vehicles', label: 'Vehicles' },
  { to: '/admin/marketing/front-page', label: 'Front page' },
  { group: 'Partners' },
  { to: '/admin/marketing/partners', label: 'Affiliates & sellers' },
  { to: '/admin/affiliate-recruiting', label: 'Affiliate recruitment' },
  { to: '/admin/marketing/abm', label: 'Business accounts' },
  { group: 'Results' },
  { to: '/admin/marketing/sales', label: 'Sales' },
  { to: '/admin/marketing/briefing', label: 'Results by engine' },
  { to: '/admin/marketing/seo-engine', label: 'Search (SEO)' },
  { to: '/admin/traffic', label: 'Visitors & traffic' },
]

// Where the manager may go. Anything else under /admin (orders, money,
// stock, settings, the team) sends them back to their workspace.
export const MARKETER_PATHS = /^\/admin(\/?$|\/(marketing(\/[a-z-]+)?|find-customers|affiliate-recruiting|products(\/[0-9a-f-]+\/page)?|vehicles(\/[a-z0-9-]+)?|studio|videos|traffic)\/?$)/

const MOBILE_TABS = {
  marketing: [
    { to: '/admin', label: 'Today', end: true, icon: I.home },
    { to: '/admin/marketing/day', label: 'My day', icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="9" /><path d="m8 12 3 3 5-6" /></svg> },
    { to: '/admin/videos', label: 'Content', icon: <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><rect x="3" y="5" width="14" height="14" rx="2" /><path d="m17 10 4-2v8l-4-2" /></svg> },
    { to: '/admin/products', label: 'Listings', icon: I.box },
  ],
  staff: [
    { to: '/admin', label: 'Home', icon: I.home, end: true },
    { to: '/admin/orders', label: 'Orders', icon: I.cart },
    { to: '/admin/products', label: 'Products', icon: I.box },
    { to: '/admin/earnings', label: 'Earnings', icon: I.coins },
  ],
  reseller: [
    { to: '/sell', label: 'Home', icon: I.home, end: true },
    { to: '/sell/products', label: 'Promote', icon: I.cart },
    { to: '/sell/earnings', label: 'Earnings', icon: I.coins },
    { to: '/sell/training', label: 'Academy', icon: I.box },
  ],
  vendor: [
    { to: '/vendor', label: 'Home', icon: I.home, end: true },
    { to: '/vendor/products', label: 'Products', icon: I.box },
    { to: '/vendor/orders', label: 'Orders', icon: I.cart },
    { to: '/vendor/earnings', label: 'Earnings', icon: I.coins },
  ],
}

// The avatar in the top bar used to be a plain <span> — it looked like a
// button on every dashboard and did nothing on any of them. It is a real
// account menu now, and it is the same menu for the founder, a vendor and an
// affiliate: who you are signed in as, the settings page that role actually
// has, the way back to the marketplace, and sign out.
//
// A vendor's "settings" is their shopfront and their payout details; an
// affiliate has no settings of their own, so they simply get fewer items
// rather than a link to a page they cannot open.
const ACCOUNT_LINKS = {
  staff: [
    { to: '/admin/settings', label: 'Settings', founder: true },
    { to: '/admin/team', label: 'Team', founder: true },
  ],
  vendor: [
    { to: '/vendor/shopfront', label: 'My shopfront' },
    { to: '/vendor/payouts', label: 'Payout details' },
  ],
  reseller: [],
}

function AccountMenu({ kind, profile, roleName, isFounder, signOut }) {
  const [open, setOpen] = useState(false)
  const box = useRef(null)

  // Close on a click anywhere else, or on Escape. Both listeners are removed
  // when the menu closes, so nothing is left attached to the document.
  useEffect(() => {
    if (!open) return
    const away = (e) => { if (box.current && !box.current.contains(e.target)) setOpen(false) }
    const esc = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])

  const name = profile?.full_name || profile?.email || 'Signed in'
  const initial = String(profile?.full_name || profile?.email || 'Z').slice(0, 1).toUpperCase()
  const links = (ACCOUNT_LINKS[kind] || []).filter((l) => !l.founder || isFounder)

  return (
    <div className="account-menu" ref={box}>
      <button type="button" className="workspace-avatar" aria-haspopup="menu"
        aria-expanded={open} aria-label="Your account"
        onClick={() => setOpen((v) => !v)}>{initial}</button>
      {open && (
        <div className="account-pop" role="menu">
          <div className="account-who">
            <strong>{name}</strong>
            <span>{roleName}</span>
          </div>
          {links.map((l) => (
            <Link key={l.to} to={l.to} role="menuitem" onClick={() => setOpen(false)}>{l.label}</Link>
          ))}
          <Link to="/account" role="menuitem" onClick={() => setOpen(false)}>Your account</Link>
          <Link to="/" role="menuitem" onClick={() => setOpen(false)}>View the marketplace</Link>
          <button type="button" role="menuitem" className="account-signout"
            onClick={() => { setOpen(false); signOut() }}>Sign out</button>
        </div>
      )}
    </div>
  )
}

// Light or dark for the work area (the shop has its own switch). Remembered
// on this device; the page sets it before showing anything (index.html).
function WorkThemeToggle() {
  const [light, setLight] = useState(() => { try { return localStorage.getItem('zm-work-theme') === 'light' } catch { return false } })
  useEffect(() => {
    const el = document.documentElement
    if (light) el.setAttribute('data-work', 'light'); else el.removeAttribute('data-work')
    try { localStorage.setItem('zm-work-theme', light ? 'light' : 'dark') } catch { /* private mode */ }
    return () => el.removeAttribute('data-work')
  }, [light])
  return (
    <button type="button" className="work-theme-toggle" onClick={() => setLight((x) => !x)} aria-label={light ? 'Switch to dark' : 'Switch to light'} title={light ? 'Dark' : 'Light'}>
      {light
        ? <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
        : <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>}
    </button>
  )
}

export default function Shell({ kind }) {
  const { profile, isFounder, advanced, setAdvanced, signOut, user, hasStore, asStore, setAsStore } = useAuth()
  const [more, setMore] = useState(false)
  const { role } = useAuth()
  const { pathname } = useLocation()
  const go = useNavigate()
  // The Marketing Manager signs the work agreement before the workspace opens.
  const [mgrStatus, setMgrStatus] = useState(null)
  const needsAgreement = kind === 'staff' && role === 'marketing'
  useEffect(() => {
    if (!needsAgreement || !user?.id) return
    supabase.from('managers').select('status').eq('user_id', user.id).maybeSingle().then(({ data }) => setMgrStatus(data?.status || 'none'), () => setMgrStatus('none'))
  }, [needsAgreement, user?.id])
  const switchTo = (store) => { setAsStore(store); go(store ? '/vendor' : '/admin') }
  const roleName = marketerRole(role)
  const navTitle = (kind === 'staff' && role === 'marketing' ? MARKETING_NAV : kind === 'staff' ? STAFF_NAV : kind === 'reseller' ? RESELLER_NAV : VENDOR_NAV)
    .filter(item => item.to && (pathname === item.to || pathname.startsWith(`${item.to}/`)))
    .sort((a,b) => b.to.length - a.to.length)[0]?.label || 'Overview'
  const marketer = kind === 'staff' && role === 'marketing'
  const allNav = (marketer ? MARKETING_NAV : kind === 'staff' ? STAFF_NAV : kind === 'reseller' ? RESELLER_NAV : VENDOR_NAV).filter(
    (n) => (!n.founder || isFounder) && (!n.advanced || advanced) && (advanced || marketer || !SIMPLE_HIDES.includes(n.to))
  )
  const tidy = (list) => list.filter((n, i, arr) => !n.group || (arr[i + 1] && arr[i + 1].to))
  // The sidebar shows the everyday pages; the rarely used ones fold away under
  // "More tools" (still in search and in the phone's More sheet).
  const nav = tidy(allNav)
  const mainNav = tidy(kind === 'staff' && !marketer ? allNav.filter((n) => n.group || !n.advanced) : allNav)
  const moreTools = kind === 'staff' && !marketer ? tidy(allNav.filter((n) => n.group ? true : n.advanced)) : []
  const [toolsOpen, setToolsOpen] = useState(() => { try { return localStorage.getItem('zm-more-tools') === '1' } catch { return false } })
  const toggleTools = () => setToolsOpen((v) => { try { localStorage.setItem('zm-more-tools', v ? '0' : '1') } catch { /* ignore */ } return !v })
  const tabs = marketer ? MOBILE_TABS.marketing : MOBILE_TABS[kind]
  // The "More" sheet used to be one grid of unrelated links. The nav array
  // already carries { group: 'Money' } markers for the sidebar, so the same
  // markers are reused to section the sheet by job. Access rules are
  // unchanged: this groups the links that `nav` already allowed through.
  const moreGroups = nav.reduce((groups, item) => {
    if (item.group) { groups.push({ title: item.group, links: [] }); return groups }
    if (!groups.length) groups.push({ title: 'Navigation', links: [] })
    if (item.to) groups[groups.length - 1].links.push(item)
    return groups
  }, []).filter((g) => g.links.length)

  // The manager stays in their workspace: orders, money, stock, settings and the team are not theirs.
  if (marketer && !MARKETER_PATHS.test(pathname)) return <Navigate to="/admin" replace />

  return (
    <div className="shell">
      <aside className="sidenav">
        <Link to="/" className="workspace-brand" aria-label="ZaMarket marketplace"><span className="workspace-mark logo"><BrandMark size={30} /></span><span><strong>ZaMarket</strong><small>BUSINESS WORKSPACE</small></span></Link>
        <div className="workspace-sidenav-label">{roleName} workspace</div>
        <nav className="sidenav-links" aria-label="Workspace navigation">
          {mainNav.map((n, i) => n.group ? <div key={i} className="group">{n.group}</div> : (
            <NavLink key={n.to} to={n.to} end={n.end}><span className="nav-icon" aria-hidden>{navIcon(n.label)}</span><span>{n.label}</span></NavLink>
          ))}
          {moreTools.length > 0 && (
            <div className="more-tools">
              <button type="button" className="more-tools-toggle" aria-expanded={toolsOpen} onClick={toggleTools}><span>More tools</span><span aria-hidden>{toolsOpen ? '−' : '+'}</span></button>
              {toolsOpen && moreTools.map((n, i) => n.group ? <div key={`m${i}`} className="group">{n.group}</div> : (
                <NavLink key={n.to} to={n.to} end={n.end}><span className="nav-icon" aria-hidden>{navIcon(n.label)}</span><span>{n.label}</span></NavLink>
              ))}
            </div>
          )}
        </nav>
        <div className="workspace-sidenav-footer">
          <Link to="/"><Icon.house /> View marketplace <Icon.arrow /></Link>
          <button onClick={signOut}><Icon.user /> Sign out</button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="workspace-current"><strong>{navTitle}</strong></div>
          {kind === 'staff' && <AdminSearch nav={(marketer ? MARKETING_NAV : STAFF_NAV).filter((n) => !n.founder || isFounder)} />}
          <div className="workspace-top-actions">{hasStore && (kind === 'staff' || asStore) && (
            <div className="ws-switch" role="group" aria-label="Workspace">
              <button type="button" className={kind === 'staff' ? 'on' : ''} onClick={() => switchTo(false)}>Manager</button>
              <button type="button" className={kind === 'vendor' ? 'on' : ''} onClick={() => switchTo(true)}>My store</button>
            </div>
          )}<Link className="workspace-store-link" to="/"><Icon.house /> <span>View store</span></Link><WorkThemeToggle /><ActionBell /><AccountMenu kind={kind} profile={profile} roleName={roleName} isFounder={isFounder} signOut={signOut} /></div>
        </header>
        <main className="content">
          {kind === 'staff' && <VideoJobsChip />}
          <ErrorBoundary home={kind === 'vendor' ? '/vendor' : kind === 'reseller' ? '/sell' : '/admin'}>
            <Suspense fallback={<Loading shape="page" />}>{needsAgreement && mgrStatus === 'invited' ? <ManagerSign onSigned={() => setMgrStatus('active')} /> : <Outlet />}</Suspense>
          </ErrorBoundary>
        </main>
      </div>

      <nav className="bottomnav">
        {tabs.map((t) => (
          <NavLink key={t.to} to={t.to} end={t.end}>{t.icon}<span>{t.label}</span></NavLink>
        ))}
        {/* "More" lights up when the page you are on lives in the menu. */}
        <button className={more || !tabs.some((t) => (t.end ? pathname === t.to : pathname.startsWith(t.to))) ? 'active' : ''} onClick={() => setMore(true)}>{I.more}<span>More</span></button>
      </nav>

      {more && (
        <>
          <div className="sheet-backdrop" onClick={() => setMore(false)} />
          <div className="sheet">
            <div className="between mb"><h3>Menu</h3><button type="button" className="btn ghost sm" onClick={() => setMore(false)}>Close</button></div>
            <div className="sheet-sections">
              {moreGroups.map((group) => (
                <section key={group.title} className="sheet-section">
                  <h4>{group.title}</h4>
                  <div className="sheet-grid">
                    {group.links.map((n) => <NavLink key={n.to} to={n.to} end={n.end} onClick={() => setMore(false)}>{n.label}</NavLink>)}
                  </div>
                </section>
              ))}
              <div className="sheet-grid"><Link to="/" onClick={() => setMore(false)}>Marketplace</Link><button type="button" onClick={() => { setMore(false); signOut() }}>Sign out</button></div>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function marketerRole(role) {
  return ({ founder: 'Founder', ops: 'Operations', finance: 'Finance', delivery: 'Delivery', marketing: 'Marketing manager', vendor: 'Vendor', reseller: 'Affiliate' })[role] || 'Business'
}
function navIcon(label) {
  if (/^overview$/i.test(label)) return <Icon.house />
  if (/marketing|campaign|advert|studio|creative|video|journal|visitor|poster/i.test(label)) return <Icon.target />
  if (/product|inventory|stock|supplie|purchases|cars|front page|lunch|item/i.test(label)) return <Icon.box />
  if (/orders|sale|checkout|deliver/i.test(label)) return <Icon.cart />
  if (/earnings|finance|payout|commission|money/i.test(label)) return <Icon.tag />
  if (/customer|vendor|seller|affiliate|people|team|lead|application|question|enquir/i.test(label)) return <Icon.user />
  if (/reports|audit|review/i.test(label)) return <Icon.grid />
  if (/setting|shopfront|shop|store/i.test(label)) return <Icon.house />
  return <Icon.arrow />
}
