import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money } from '../../lib/format'
import { waNumber } from '../../lib/phone'
import { Loading, useToast } from '../../components/ui'
import { SourceRing, Spark, n, shortDay } from './OfficeToday'
import { DayCard } from './ManagerDay'
import '../../office.css'

// The marketing manager's desk, in the same style as the founder's office.
// It shows only what is theirs to act on, and only from their start date:
// who to call, new orders to pass on, enquiries and where they came from,
// their posts, and their own pay. No set-up, no old sales, no money going
// out. Every figure comes from manager_today in one call.
const SOURCE_NAMES = { google_ads: 'Google ads', meta_ads: 'Facebook and Instagram ads', search: 'Google search', status: 'WhatsApp Status', direct: 'Came straight to the site', facebook: 'Facebook posts', instagram: 'Instagram', tiktok: 'TikTok' }
const srcName = (ch) => SOURCE_NAMES[ch] || ch.charAt(0).toUpperCase() + ch.slice(1)
const ago = (t) => {
  const m = Math.round((Date.now() - new Date(t).getTime()) / 60000)
  if (m < 60) return `${Math.max(m, 1)} min ago`
  if (m < 24 * 60) return `${Math.round(m / 60)} h ago`
  return shortDay(String(t).slice(0, 10))
}

export default function ManagerToday() {
  const { profile } = useAuth()
  const toast = useToast()
  const [asked, setAsked] = useState(false)
  const [open, setOpen] = useState(false)
  const { data: o, error, loading, reload } = useData(async () => {
    const { data, error: e } = await supabase.rpc('manager_today')
    if (e) throw new Error(/manager_today|schema cache/i.test(e.message) ? 'This page is being switched on. Try again in a few minutes.' : e.message)
    return data
  }, [])
  useEffect(() => {
    const go = () => { if (window.location.hash === '#mt-calls') setOpen(true) }
    go(); window.addEventListener('hashchange', go)
    return () => window.removeEventListener('hashchange', go)
  }, [])
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (!o || !/^mt-[a-z]+$/.test(id)) return
    if (id === 'mt-calls') setOpen(true)
    const t = setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60)
    return () => clearTimeout(t)
  }, [o])

  if (loading && !o) return <Loading shape="page" />
  if (!error && o?.status !== 'active') return <div className="card stack-sm"><strong>{o?.status === 'ended' ? 'Your Marketing Manager agreement has ended.' : 'Your workspace is being set up.'}</strong><p className="small muted">{o?.status === 'ended' ? 'JazakAllahu khairan for your work. Your earlier pay statements stay in Your role and pay.' : 'Abubakr will send your work agreement shortly.'}</p></div>
  if (error) return <div className="card stack-sm" role="alert"><strong>Your desk could not load.</strong><p className="small muted">{error}</p><button type="button" className="btn sm" onClick={reload}>Try again</button></div>

  const firstName = (profile?.full_name || '').split(' ')[0]
  const dateLine = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
  const goal = n(o.goal) || 5
  const series = o.series || []
  const sources = (o.sources || []).map((s) => ({ ...s, v: n(s.v) }))
  const srcTotal = sources.reduce((t, s) => t + s.v, 0)
  const calls = o.calls || []
  const orders = o.new_orders || []
  const unconfirmed = orders.filter((r) => !r.confirmed)
  const pay = o.pay || {}
  const shares = pay.lines || []
  const posts = o.posts || []
  const welcome = o.welcome || []
  const welcomed = (w) => { if (!w.welcomed) supabase.rpc('manager_mark_welcomed', { p_kind: w.kind, p_id: w.id }).then(() => setTimeout(reload, 1500), () => {}) }
  const askShares = async () => {
    const { data, error: e } = await supabase.rpc('manager_request_shares')
    if (e) return toast(e.message, true)
    setAsked(true); toast(`Asked for ${money(data.total)}. Abubakr has been told.`); reload()
  }
  const VIA = { direct: 'Our marketing', affiliate: 'Via affiliate', car_direct: 'Car, our marketing', car_affiliate: 'Car, via affiliate', refund: 'Refunded sale' }
  const call = (p) => `tel:${String(p || '').replace(/\s/g, '')}`
  const wa = (p, name, text) => `https://wa.me/${waNumber(p)}?text=${encodeURIComponent(text || `Hi ${String(name || '').split(' ')[0]}, this is ZaMarket.`)}`

  return (
    <div className="office">
      <div className="of-head">
        <div><h1>Hi {firstName}</h1><p>{dateLine}</p></div>
        <div className="of-acts">
          <DayCard live={{ unconfirmed: unconfirmed.length, questions: n(o.questions), calls: calls.length, welcome: welcome.filter((w) => !w.welcomed).length }} />
          <Link className="btn sm" to="/admin/marketing/car-posts">Post a car</Link>
          <Link className="btn sm primary" to="/admin/videos">Make a video</Link>
        </div>
      </div>

      <div className="of-kpis">
        <div className="of-kpi"><div><small>Contacted us today</small><b>{n(o.today)}<span className="mt-of"> / {goal}</span></b>
          <span className={n(o.today) >= goal ? 'of-d up' : 'of-d'}>{n(o.today) >= goal ? 'Goal reached' : `${goal - n(o.today)} more to reach today's goal`}</span></div><Spark values={series.map((d) => n(d.v))} /></div>
        <div className="of-kpi"><div><small>New orders</small><b>{orders.length}</b>
          <span className={unconfirmed.length ? "of-d wait" : "of-d"}>{unconfirmed.length ? `${unconfirmed.length} not confirmed by Abubakr yet` : 'All passed on'}</span></div></div>
        <div className="of-kpi"><div><small>To contact today</small><b>{calls.length}</b>
          <span className="of-d">{n(o.followups)} follow-up{n(o.followups) === 1 ? '' : 's'} due, {n(o.requests)} new request{n(o.requests) === 1 ? '' : 's'}</span></div></div>
        <div className="of-kpi"><div><small>Your pay this month</small><b>{money(n(pay.salary) + n(pay.earned))}</b>
          <span className="of-d">{money(pay.salary)} salary + {money(pay.earned)} from sales</span></div></div>
      </div>

      <section id="mt-calls" className={`of-card mt-drop${open ? ' open' : ''}`}>
        <button type="button" className="mt-drop-h" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="of-ti">{calls.length}</span>
          <span className="mt-drop-t"><b>Call or message today</b><small>{calls.length ? calls.map((c) => c.name.split(' ')[0]).join(', ') : 'Nobody waiting right now'}</small></span>
          <span className="mt-drop-c">{open ? 'Hide' : 'Show'}<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><path d="m6 9 6 6 6-6" /></svg></span>
        </button>
        {open && (
          <div className="of-body mt-drop-b">
            {calls.map((c) => (
              <div className="of-task" key={c.id}>
                <span className="of-ti">{c.kind === 'followup' ? 'F' : c.kind === 'application' ? 'A' : 'R'}</span>
                <div><b>{c.name}</b><small>{c.want}{c.budget ? `, up to ${money(c.budget)}` : ''} · {c.kind === 'followup' ? 'follow-up due today' : c.kind === 'application' ? 'applied on the website' : `asked ${ago(c.at)}`}</small></div>
                <a className="btn sm primary" href={wa(c.phone, c.name)} target="_blank" rel="noreferrer">WhatsApp</a>
                <a className="btn sm" href={call(c.phone)}>Call</a>
              </div>
            ))}
            <Link className="small" to="/admin/marketing/leads">All leads</Link>
          </div>
        )}
      </section>

      <div className="of-g11">
        <section className="of-card" id="mt-orders">
          <header><h3>New orders</h3><span>Abubakr arranges delivery</span></header>
          <div className="of-body">
            {orders.length ? orders.map((r) => (
              <div className="of-task" key={r.order_number}>
                <span className="of-ti">O</span>
                <div><b>#{r.order_number} {r.items}</b><small>{r.buyer}, {r.area} · {money(r.total)} · {ago(r.at)}</small></div>
                {r.confirmed ? <span className="of-chip ok">Confirmed</span> : <a className="btn sm" href={call(o.founder_phone)}>Call Abubakr</a>}
              </div>
            )) : <p className="small muted">New orders appear here the moment they come in.</p>}
            <div className="of-alert soft">If an order is not confirmed within 30 minutes, call or WhatsApp Abubakr so the buyer is not kept waiting.</div>
          </div>
        </section>
        <section className="of-card">
          <header><h3>Also today</h3></header>
          <div className="of-body">
            <Link className="of-task" to="/admin/marketing/questions"><span className="of-ti">Q</span><div><b>Questions from shoppers</b><small>{n(o.questions) ? `${n(o.questions)} without an answer` : 'Every question answered'}</small></div><span className={n(o.questions) ? 'of-chip wait' : 'of-chip ok'}>{n(o.questions) || 'Clear'}</span></Link>
            <Link className="of-task" to="/admin/marketing/partners"><span className="of-ti">A</span><div><b>Applications to contact</b><small>{n(o.applications) ? `${n(o.applications)} ${n(o.applications) === 1 ? 'person wants' : 'people want'} to join` : 'Everyone has been contacted'}</small></div><span className={n(o.applications) ? 'of-chip wait' : 'of-chip ok'}>{n(o.applications) || 'Clear'}</span></Link>
            <Link className="of-task" to="/admin/marketing/wanted"><span className="of-ti">R</span><div><b>New buyer requests</b><small>{n(o.unseen_requests) ? `${n(o.unseen_requests)} not opened yet` : 'All opened'}</small></div><span className={n(o.unseen_requests) ? 'of-chip wait' : 'of-chip ok'}>{n(o.unseen_requests) || 'Clear'}</span></Link>
            <Link className="of-task" to="/admin/videos"><span className="of-ti">V</span><div><b>Post today</b><small>A video, a car or a product. No music; nasheed only without instruments.</small></div><span className="of-chip ok">Video maker</span></Link>
          </div>
        </section>
      </div>

      <div className="of-g21">
        <section className="of-card" id="mt-welcome">
          <header><h3>Welcome new partners</h3><Link to="/admin/marketing/partners">All affiliates and sellers</Link></header>
          <div className="of-body">
            {welcome.length ? (
              <table className="of-table mt-welcome"><thead><tr><th>Who</th><th>Joined</th><th>Welcomed</th><th>First step</th><th /></tr></thead>
                <tbody>{welcome.map((w) => (
                  <tr key={w.id}>
                    <td><b>{w.name}</b><br /><span className="muted">{w.kind === 'seller' ? 'Seller' : 'Affiliate'}{w.area ? `, ${w.area}` : ''}</span></td>
                    <td className="muted">{ago(w.joined)}</td>
                    <td><span className={w.welcomed ? 'of-chip ok' : 'of-chip wait'}>{w.welcomed ? 'Done' : 'Not yet'}</span></td>
                    <td><span className={w.first ? 'of-chip ok' : 'of-chip wait'}>{w.first ? (w.kind === 'seller' ? 'Listed' : 'Shared') : (w.kind === 'seller' ? 'No listing yet' : 'No share yet')}</span></td>
                    <td className="num"><a className="btn sm" onClick={() => welcomed(w)} href={wa(w.phone, w.name, w.welcomed ? undefined : `Assalamu alaikum ${String(w.name).split(' ')[0]}, welcome to ZaMarket! I'm ${firstName}, I look after our ${w.kind === 'seller' ? 'sellers' : 'affiliates'}. Can I show you how to get started?`)} target="_blank" rel="noreferrer">WhatsApp</a></td>
                  </tr>
                ))}</tbody></table>
            ) : <p className="small muted">New affiliates and sellers appear here when they join, so you can welcome them and help with their first step.</p>}
            <p className="small muted mt-note">Welcome each one in their first day, then help until they have made their first share or listing.</p>
          </div>
        </section>
        <section className="of-card">
          <header><h3>Where people found us</h3><span>Since you started</span></header>
          <div className="of-body">
            <div className="of-src"><SourceRing sources={sources.map((s) => ({ ...s, ch: s.ch }))} total={srcTotal} label="people" />
              <p className="small muted">People who messaged or called us, by where they found us. Put the tagged link in every post so your posts show up here.</p></div>
            <table className="of-table"><tbody>{sources.map((s, i) => (
              <tr key={s.ch}><td><i className={`of-sw s${Math.min(i, 5)}`} />{srcName(s.ch)}</td><td className="num">{s.v}</td><td className="num muted">{s.orders} order{s.orders === 1 ? '' : 's'}</td></tr>
            ))}</tbody></table>
          </div>
        </section>
      </div>

      <div className="of-g11">
        <section className="of-card">
          <header><h3>Your pay, {new Date().toLocaleDateString('en-GB', { month: 'long' })}</h3><span>Salary paid on the {n(pay.pay_day) || 5}th of next month</span></header>
          <div className="of-body">
            <div className="of-fill">
              <div className="of-mini mt-mini">
                <div><small>Salary</small><b>{money(pay.salary)}</b><span>fixed</span></div>
                <div><small>From sales</small><b>{money(pay.earned)}</b><span>{shares.length} sale{shares.length === 1 ? '' : 's'}</span></div>
                <div><small>{n(pay.requested) ? 'Asked for' : 'Ready to ask for'}</small><b>{money(n(pay.ready) + n(pay.requested))}</b><span>{money(pay.waiting)} waiting on delivery</span></div>
              </div>
              <table className="of-table clip"><thead><tr><th>Sale</th><th>How it came</th><th className="num">Your share</th><th /></tr></thead>
                <tbody>{!shares.length && <tr><td colSpan={4} className="muted">Your shares appear here once a sale is delivered.</td></tr>}{shares.map((l) => (
                  <tr key={l.id}><td>{l.item}</td><td className="muted">{VIA[l.via] || l.via}{l.pct ? ` (${n(l.pct)}%)` : ''}</td><td className="num">{money(l.amount)}</td><td className="num"><span className={['ready', 'paid'].includes(l.status) ? 'of-chip ok' : 'of-chip wait'}>{{ ready: 'Ready', requested: 'Asked', paid: 'Paid', waiting: 'Waiting' }[l.status] || l.status}</span></td></tr>
                ))}</tbody></table>
              <div className="mt-payrow">
                <button type="button" className="btn sm primary" disabled={!n(pay.ready) || asked} onClick={askShares}>{n(pay.requested) && !n(pay.ready) ? 'Asked, Abubakr will send it' : `Ask for ${money(pay.ready)} now`}</button>
                <Link className="btn sm" to="/admin/marketing/role">My agreement</Link>
              </div>
            </div>
          </div>
        </section>
        <section className="of-card">
          <header><h3>Your posts</h3><span>Last 30 days</span></header>
          <div className="of-body">
            <div className="of-fill"><table className="of-table clip tall"><thead><tr><th>Post</th><th className="num">Views</th><th className="num">Likes</th><th className="num">Shares</th><th className="num">Comments</th></tr></thead>
              <tbody>{!posts.length && <tr><td colSpan={5} className="muted">No posts in the last 30 days yet.</td></tr>}{posts.map((p) => (
                <tr key={p.id}><td><span className="muted">{p.platform}, {shortDay(p.date)}</span><br />{p.text}</td><td className="num">{n(p.views).toLocaleString()}</td><td className="num">{p.likes}</td><td className="num">{p.shares}</td><td className="num">{p.comments}</td></tr>
              ))}</tbody></table></div>
            <p className="small muted">Make more of what gets comments and shares, not only views. Posts appear here once the pages are synced.</p>
          </div>
        </section>
      </div>
    </div>
  )
}
