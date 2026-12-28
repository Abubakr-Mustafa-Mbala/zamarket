import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import SaleMoney from '../../components/SaleMoney'
import MoneyResult, { CostBox, MoneyRules } from '../../components/MoneyResult'
import PeopleToPay, { loadPeople } from '../../components/PeopleToPay'
import { useAuth } from '../../lib/auth'
import { money } from '../../lib/format'
import { waNumber } from '../../lib/phone'
import { Loading } from '../../components/ui'
import '../../office.css'

// The founder's desk, in the order he asks: are we making money, who do I pay,
// what is waiting for me, the last sales, and then visitors. The charts are
// folded under More numbers. Visitor figures come from office_today (SQL 83).
const PERIODS = [[7, '7 days'], [28, '28 days'], [90, '90 days']]
const SOURCE_NAMES = { direct: 'Direct and WhatsApp chats', facebook: 'Facebook', search: 'Google', instagram: 'Instagram', status: 'WhatsApp Status', whatsapp: 'Shared WhatsApp links', tiktok: 'TikTok', email: 'Email' }
const sourceName = (ch) => SOURCE_NAMES[ch] || ch.charAt(0).toUpperCase() + ch.slice(1)
function pageName(path) {
  if (path === '/') return 'Home'
  if (path === '/apply/reseller' || path === '/affiliates') return 'Become an affiliate'
  if (path === '/apply/vendor' || path === '/grow') return 'Sell on ZaMarket'
  if (path.startsWith('/lunch')) return 'Weekly lunch'
  if (path.startsWith('/search')) return 'Search'
  if (path.startsWith('/motors') || path.startsWith('/cars')) return 'ZaMarket Motors'
  if (path.startsWith('/p/')) return 'A product page'
  if (path.startsWith('/journal')) return 'Journal'
  return path.replace(/^\//, '').replace(/[-/]+/g, ' ').replace(/^./, (c) => c.toUpperCase())
}
export const shortDay = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const pct = (a, b) => (b > 0 ? Math.round(((a - b) / b) * 100) : null)
export const n = (v) => Number(v) || 0

export function Spark({ values }) {
  const w = 110; const h = 32; const m = Math.max(1, ...values)
  const pts = values.map((v, i) => `${(i * w) / Math.max(1, values.length - 1)},${h - 2 - (v / m) * (h - 4)}`).join(' ')
  return <svg className="of-spark" viewBox={`0 0 ${w} ${h}`} height={h} preserveAspectRatio="none" aria-hidden><polyline points={pts} /></svg>
}

// Daily visitors: a smooth line over a light grid, a dashed line for a usual
// day, and the last day marked.
function VisitorChart({ series, usual, W = 720, H = 330 }) {
  const L = 34; const R = 14; const T = 14; const B = 28
  const vals = series.map((p) => n(p.v))
  const top = Math.max(20, Math.ceil(Math.max(...vals, usual) * 1.1 / 20) * 20)
  const X = (i) => L + (i * (W - L - R)) / Math.max(1, vals.length - 1)
  const Y = (v) => T + (1 - v / top) * (H - T - B)
  let d = `M${X(0)},${Y(vals[0])}`
  for (let i = 1; i < vals.length; i += 1) { const cx = (X(i - 1) + X(i)) / 2; d += ` C${cx},${Y(vals[i - 1])} ${cx},${Y(vals[i])} ${X(i)},${Y(vals[i])}` }
  const last = vals.length - 1
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => Math.round(top * f))
  const marks = [0, Math.round(last / 4), Math.round(last / 2), Math.round((last * 3) / 4), last]
  const tipX = Math.max(L + 4, X(last) - 122)
  return (
    <svg className="of-chart" viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img" aria-label={`Visitors each day; the last day had ${vals[last]}`}>
      {ticks.map((t) => <g key={t}><line x1={L} x2={W - R} y1={Y(t)} y2={Y(t)} className="of-grid" /><text x={L - 8} y={Y(t) + 4} textAnchor="end" className="of-axis">{t}</text></g>)}
      {usual > 0 && <line x1={L} x2={W - R} y1={Y(usual)} y2={Y(usual)} className="of-usual" />}
      <path d={`${d} L${X(last)},${Y(0)} L${X(0)},${Y(0)} Z`} className="of-area" />
      <path d={d} className="of-line" />
      {marks.map((i, k) => <text key={i} x={X(i)} y={H - 6} textAnchor={k === 0 ? 'start' : k === marks.length - 1 ? 'end' : 'middle'} className="of-axis">{k === marks.length - 1 ? 'Today' : shortDay(series[i].day)}</text>)}
      <line x1={X(last)} x2={X(last)} y1={T} y2={Y(0)} className="of-grid" />
      <circle cx={X(last)} cy={Y(vals[last])} r="5" className="of-dot" />
      <g transform={`translate(${tipX},${Math.max(T, Y(vals[last]) - 48)})`}>
        <rect width="110" height="40" rx="7" className="of-tip" />
        <text x="11" y="17" className="of-tip1">Today</text>
        <text x="11" y="33" className="of-tip2">{vals[last]} visitors</text>
      </g>
    </svg>
  )
}

// The chart is drawn at the size of its box (so it fills the card beside a
// tall neighbour, with no empty space and no stretched text).
export function ChartBox({ children }) {
  const ref = useRef(null)
  const [size, setSize] = useState({ w: 720, h: 300 })
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return undefined
    const ro = new ResizeObserver(([e]) => { const { width, height } = e.contentRect; if (width > 50) setSize({ w: Math.round(width), h: Math.max(220, Math.round(height)) }) })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return <div ref={ref} className="of-chartbox">{children(size.w, size.h)}</div>
}

export function SourceRing({ sources, total, label = 'visitors' }) {
  const r = 54; const c = 2 * Math.PI * r; let off = 0
  return (
    <svg viewBox="0 0 140 140" width="140" height="140" className="of-ring" aria-hidden>
      <circle r={r} cx="70" cy="70" className="of-ring-bg" />
      {sources.map((s, i) => {
        const seg = (n(s.v) / Math.max(1, total)) * c
        const el = <circle key={s.ch} r={r} cx="70" cy="70" className={`of-ring-seg s${Math.min(i, 5)}`} strokeDasharray={`${Math.max(seg - 1.5, 0.6)} ${c}`} strokeDashoffset={-off} transform="rotate(-90 70 70)" />
        off += seg
        return el
      })}
      <text x="70" y="68" textAnchor="middle" className="of-ring-n">{total.toLocaleString()}</text>
      <text x="70" y="86" textAnchor="middle" className="of-ring-l">{label}</text>
    </svg>
  )
}

export default function OfficeToday() {
  const { profile } = useAuth()
  const [days, setDays] = useState(28)
  const { data: o, error, loading, reload } = useData(async () => {
    const { data, error: e } = await supabase.rpc('office_today', { p_days: days })
    if (e) throw new Error(/office_today|schema cache/i.test(e.message) ? 'Run SQL 83 in Supabase to switch this page on.' : e.message)
    return data
  }, [days])
  // Any payment or cost saved here brings every figure on the page up to date.
  const [stamp, setStamp] = useState(0)
  const [cost, setCost] = useState(false)
  const refresh = () => setStamp((v) => v + 1)
  const { data: people, error: peopleError } = useData(() => loadPeople(), [stamp])
  const { data: cash } = useData(async () => { const { data, error: e } = await supabase.rpc('sale_money', { p_limit: 4 }); if (e) throw new Error(e.message); return data }, [stamp])
  const sales = Array.isArray(cash?.sales) ? cash.sales : []

  if (loading && !o) return <Loading shape="page" />
  if (error) return <div className="card stack-sm" role="alert"><strong>The overview could not load.</strong><p className="small muted">{error}</p><button type="button" className="btn sm" onClick={reload}>Try again</button></div>

  const series = o.series || []
  const usual = Math.round(n(o.usual))
  const vsYesterday = pct(n(o.today), n(o.yesterday))
  const vsWeek = pct(n(o.week), n(o.prev_week))
  const sources = o.sources || []
  const srcTotal = sources.reduce((t, s) => t + n(s.v), 0)
  const fb = sources.find((s) => s.ch === 'facebook')
  const f = o.funnel || {}
  const steps = [['Visited the site', n(f.visits)], ['Opened a product', n(f.products)], ['Added to cart', n(f.carts)], ['Placed an order', n(f.orders)]]
  const apps = o.applications || []
  const open = apps.length + n(o.to_confirm) + n(o.questions)
  const firstName = (profile?.full_name || '').split(' ')[0]
  const dateLine = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const period = PERIODS.find(([v]) => v === days)[1]

  return (
    <div className="office">
      <div className="of-head">
        <div><h1>{firstName ? `Hi ${firstName}` : 'Overview'}</h1><p>{dateLine}</p></div>
        <div className="of-acts">
          <Link className="btn sm primary" to="/admin/orders?new=1">Record a sale</Link>
          <button type="button" className="btn sm" onClick={() => setCost(true)}>Add a cost</button>
          <Link className="btn sm" to="/admin/products">Add product</Link>
          <Link className="btn sm" to="/admin/vehicles">Add car</Link>
          <Link className="btn sm" to="/admin/videos">Make a video</Link>
        </div>
      </div>

      <div className="of-g11 of-first">
        <section className="of-card">
          <header><h3>Are we making money?</h3></header>
          <div className="of-body"><MoneyResult stamp={stamp} onCost={() => setCost(true)} /></div>
        </section>
        <div className="of-col">
          <section className="of-card">
            <header><h3>Pay these people</h3></header>
            <div className="of-body">{peopleError ? <div role="alert"><p className="small">The list did not load.</p><button type="button" className="btn sm" onClick={refresh}>Try again</button></div> : people ? <PeopleToPay people={people} onPaid={refresh} /> : <Loading />}</div>
          </section>
          <section className="of-card">
            <header><h3>Waiting for you</h3><span>{open ? `${open} open` : 'All clear'}</span></header>
            <div className="of-body">
              {apps.map((a) => (
                <div className="of-task" key={a.id}>
                  <div><b>{a.kind === 'seller' ? 'Seller' : 'Affiliate'} application: {a.name}</b><small>{[a.area, a.web ? 'applied on the website, no account yet' : 'waiting for approval'].filter(Boolean).join(', ')}</small></div>
                  {a.phone
                    ? <a className="btn sm primary" href={`https://wa.me/${waNumber(a.phone)}?text=${encodeURIComponent(`Hi ${String(a.name || '').split(' ')[0]}, this is ZaMarket.`)}`} target="_blank" rel="noreferrer">WhatsApp</a>
                    : <Link className="btn sm" to={`/admin/marketing/partners?tab=${a.kind === 'seller' ? 'sellers' : 'affiliates'}`}>Open</Link>}
                </div>
              ))}
              <Link className="of-task" to="/admin/orders?status=pending"><div><b>Orders to confirm</b><small>{n(o.to_confirm) ? `${n(o.to_confirm)} waiting for your call` : 'Nothing waiting'}</small></div><span className={n(o.to_confirm) ? 'of-chip wait' : 'of-chip ok'}>{n(o.to_confirm) || 'Clear'}</span></Link>
              <Link className="of-task" to="/admin/marketing/questions"><div><b>Questions from shoppers</b><small>{n(o.questions) ? `${n(o.questions)} without an answer` : 'Every question answered'}</small></div><span className={n(o.questions) ? 'of-chip wait' : 'of-chip ok'}>{n(o.questions) || 'Clear'}</span></Link>
            </div>
          </section>
          <section className="of-card">
            <header><h3>Latest sales</h3><Link className="small" to="/admin/orders">All orders</Link></header>
            <div className="of-body">
              {sales.length ? sales.map((x) => (
                <details key={x.id} className="sm-sale">
                  <summary><div><b>#{x.number} {x.items || ''}</b><small>{shortDay(String(x.at).slice(0, 10))}{x.customer ? `, ${x.customer}` : ''}</small></div><div><b>{money(x.total)}</b><small>{x.expected ? 'Not finished yet' : `We keep ${money(x.parts.find((y) => y.who === 'zamarket')?.amount)}`}</small></div></summary>
                  <SaleMoney sale={x} onChange={refresh} />
                  <Link className="small" to={`/admin/orders/${x.id}`}>Open the order</Link>
                </details>
              )) : <p className="small muted">When you record a sale, it shows here with who gets what.</p>}
            </div>
          </section>
        </div>
      </div>

      <section className="of-card">
        <header><h3>Visitors</h3>
          <div className="of-seg" role="tablist" aria-label="Period for the charts">
            {PERIODS.map(([v, l]) => <button key={v} type="button" role="tab" aria-selected={days === v} className={days === v ? 'on' : ''} onClick={() => setDays(v)}>{l}</button>)}
          </div>
        </header>
        <div className="of-body of-vis">
          <div className="of-visn">
            <div><small>Today</small><b>{n(o.today)}</b><span className={vsYesterday == null ? 'of-d' : vsYesterday >= 0 ? 'of-d up' : 'of-d down'}>{n(o.yesterday)} yesterday</span></div>
            <div><small>Last 7 days</small><b>{n(o.week).toLocaleString()}</b><span className={vsWeek == null ? 'of-d' : vsWeek >= 0 ? 'of-d up' : 'of-d down'}>{n(o.prev_week).toLocaleString()} the week before</span></div>
          </div>
          <div className="of-chartcol">
            <div className="of-leg"><span><i className="l" />Visitors</span>{usual > 0 && <span><i className="u" />A usual day ({usual})</span>}</div>
            <ChartBox>{(w, h) => series.length > 1 && <VisitorChart series={series} usual={usual} W={w} H={h} />}</ChartBox>
          </div>
        </div>
      </section>

      <details className="of-card of-fold">
        <summary><b>How every payment is worked out</b><small>Every rule that can cost you money, bonuses too</small></summary>
        <div className="of-body"><MoneyRules /><Link className="btn sm" to="/admin/settings">Change these in Settings</Link></div>
      </details>

      <details className="of-fold2">
        <summary className="of-card"><b>More numbers</b><small>Where visitors come from, the most viewed products and pages</small></summary>
      <div className="of-g11">
        <section className="of-card">
          <header><h3>Traffic sources</h3><span>Last {period}</span></header>
          <div className="of-body">
            <div className="of-src">
              <SourceRing sources={sources} total={srcTotal} />
              <p>{fb && srcTotal ? `Facebook brings ${Math.round((n(fb.v) / srcTotal) * 100)}% of visitors. ` : ''}Visits from WhatsApp chats usually show as direct, because WhatsApp hides where a link was tapped.</p>
            </div>
            <table className="of-table">
              <tbody>{sources.map((s, i) => <tr key={s.ch}><td><i className={`of-sw s${Math.min(i, 5)}`} />{sourceName(s.ch)}</td><td className="num">{n(s.v)}</td><td className="num muted">{srcTotal ? Math.round((n(s.v) / srcTotal) * 100) : 0}%</td></tr>)}</tbody>
            </table>
          </div>
        </section>
        <section className="of-card">
          <header><h3>From visit to order</h3><span>Last {period}</span></header>
          <div className="of-body">
            <div className="of-fill">
            {steps.map(([label, v], i) => (
              <div className="of-step" key={label}>
                <div className="of-step-t"><span>{label}</span><b>{v.toLocaleString()}</b></div>
                <div className="of-bar"><i style={{ width: `${Math.max(steps[0][1] ? (v / steps[0][1]) * 100 : 0, v ? 0.8 : 0)}%` }} /></div>
                <small>{i === 0 ? `All visits, last ${period}` : steps[i - 1][1] ? `${((v / steps[i - 1][1]) * 100).toFixed(1)}% of the step before` : 'None yet'}</small>
              </div>
            ))}
            </div>
            {n(f.carts) > n(f.orders) && <div className="of-alert">{n(f.carts)} added something to their cart, and {n(f.orders)} ordered. Checkout is where sales are lost.</div>}
            <div className="of-mini">
              <div><small>Best day</small><b>{n(o.best?.v)}</b><small>{o.best ? shortDay(o.best.day) : ''}</small></div>
              <div><small>A usual day</small><b>{usual}</b><small>visitors</small></div>
              <div><small>Visit to order</small><b>{n(f.visits) ? `${((n(f.orders) / n(f.visits)) * 100).toFixed(1)}%` : '0%'}</b><small>{n(f.orders)} in {n(f.visits).toLocaleString()}</small></div>
            </div>
          </div>
        </section>
        <section className="of-card">
          <header><h3>Most viewed products</h3><span>Product page views, last {period}</span></header>
          <div className="of-body">
            {(o.top_products || []).length ? (
              <div className="of-fill"><table className="of-table clip tall"><thead><tr><th>Product</th><th>Category</th><th className="num">Views</th><th /></tr></thead>
                <tbody>{o.top_products.map((p) => <tr key={p.slug}><td><Link to={`/p/${p.slug}`}>{p.name}</Link></td><td className="muted">{p.category}</td><td className="num">{p.n}</td><td><div className="of-mb"><i style={{ width: `${(p.n / o.top_products[0].n) * 100}%` }} /></div></td></tr>)}</tbody></table></div>
            ) : <p className="small muted">Product views show here once people open products.</p>}
          </div>
        </section>
        <section className="of-card">
          <header><h3>Pages people land on</h3><span>Visitors, last {period}</span></header>
          <div className="of-body">
            {(o.top_pages || []).length ? (
              <div className="of-fill"><table className="of-table tall"><thead><tr><th>Page</th><th className="num">Visitors</th><th /></tr></thead>
                <tbody>{o.top_pages.map((p) => <tr key={p.path}><td>{pageName(p.path)}</td><td className="num">{p.v}</td><td><div className="of-mb"><i style={{ width: `${(p.v / o.top_pages[0].v) * 100}%` }} /></div></td></tr>)}</tbody></table></div>
            ) : <p className="small muted">Pages show here once people visit.</p>}
            <div className="of-shop">
              <div><b>{n(o.shop?.products)}</b><small>live products</small></div>
              <div><b>{n(o.shop?.sellers)}</b><small>sellers</small></div>
              <div><b>{n(o.shop?.affiliates)}</b><small>affiliates</small></div>
            </div>
          </div>
        </section>
      </div>
      </details>
      {cost && <CostBox onClose={() => setCost(false)} onSaved={() => { setCost(false); refresh() }} />}
    </div>
  )
}
