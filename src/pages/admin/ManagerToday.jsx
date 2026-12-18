import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money } from '../../lib/format'
import { waNumber } from '../../lib/phone'
import { Loading } from '../../components/ui'
import { SourceRing, Spark, n, shortDay } from './OfficeToday'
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
  const [asked, setAsked] = useState(false)
  const [open, setOpen] = useState(false)
  const { data: o, error, loading, reload } = useData(async () => {
    const { data, error: e } = await supabase.rpc('manager_today')
    if (e) throw new Error(/manager_today|schema cache/i.test(e.message) ? 'This page is being switched on. Try again in a few minutes.' : e.message)
    return data
  }, [])

  if (loading && !o) return <Loading shape="page" />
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
  const call = (p) => `tel:${String(p || '').replace(/\s/g, '')}`
  const wa = (p, name, text) => `https://wa.me/${waNumber(p)}?text=${encodeURIComponent(text || `Hi ${String(name || '').split(' ')[0]}, this is ZaMarket.`)}`

  return (
    <div className="office">
      <div className="of-head">
        <div><h1>Hi {firstName}</h1><p>{dateLine}</p></div>
        <div className="of-acts">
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

      <section className={`of-card mt-drop${open ? ' open' : ''}`}>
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
        <section className="of-card">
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
            <Link className="of-task" to="/admin/marketing/today"><span className="of-ti">T</span><div><b>Today's tasks</b><small>{n(o.tasks_done)} of {n(o.tasks)} done</small></div><span className={n(o.tasks_done) >= n(o.tasks) ? 'of-chip ok' : 'of-chip wait'}>{n(o.tasks_done) >= n(o.tasks) ? 'Done' : `${n(o.tasks) - n(o.tasks_done)} left`}</span></Link>
            <Link className="of-task" to="/admin/marketing/car-posts"><span className="of-ti">C</span><div><b>Car posts</b><small>{n(o.cars_to_post) ? `${n(o.cars_to_post)} car${n(o.cars_to_post) === 1 ? '' : 's'} not posted this week` : 'Every car posted this week'}</small></div><span className={n(o.cars_to_post) ? 'of-chip wait' : 'of-chip ok'}>{n(o.cars_to_post) ? 'To post' : 'Done'}</span></Link>
          </div>
        </section>
      </div>

      <div className="of-g21">
        <section className="of-card">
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
                    <td className="num"><a className="btn sm" href={wa(w.phone, w.name, w.welcomed ? undefined : `Assalamu alaikum ${String(w.name).split(' ')[0]}, welcome to ZaMarket! I'm ${firstName}, I look after our ${w.kind === 'seller' ? 'sellers' : 'affiliates'}. Can I show you how to get started?`)} target="_blank" rel="noreferrer">WhatsApp</a></td>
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
          <header><h3>Your pay, {new Date().toLocaleDateString('en-GB', { month: 'long' })}</h3><span>Paid on the 5th of next month</span></header>
          <div className="of-body">
            <div className="of-fill">
              <div className="of-mini mt-mini">
                <div><small>Salary</small><b>{money(pay.salary)}</b><span>fixed</span></div>
                <div><small>From sales</small><b>{money(pay.earned)}</b><span>{shares.length} sale{shares.length === 1 ? '' : 's'}</span></div>
                <div><small>Ready to ask for</small><b>{money(pay.ready)}</b><span>{money(pay.waiting)} waiting on delivery</span></div>
              </div>
              <table className="of-table clip"><thead><tr><th>Sale</th><th>How it came</th><th className="num">Your share</th><th /></tr></thead>
                <tbody>{shares.map((l) => (
                  <tr key={l.id}><td>{l.item}</td><td className="muted">{l.via}</td><td className="num">{money(l.amount)}</td><td className="num"><span className={l.ready ? 'of-chip ok' : 'of-chip wait'}>{l.ready ? 'Ready' : 'Waiting'}</span></td></tr>
                ))}</tbody></table>
              <div className="mt-payrow">
                <button type="button" className="btn sm primary" disabled={!n(pay.ready) || asked} onClick={() => setAsked(true)}>{asked ? 'Asked, Abubakr will send it' : `Ask for ${money(pay.ready)} now`}</button>
                <Link className="btn sm" to="/admin/marketing/role">My agreement</Link>
              </div>
            </div>
          </div>
        </section>
        <section className="of-card">
          <header><h3>Your posts</h3><span>Last 30 days</span></header>
          <div className="of-body">
            <div className="of-fill"><table className="of-table clip tall"><thead><tr><th>Post</th><th className="num">Views</th><th className="num">Likes</th><th className="num">Shares</th><th className="num">Contacts</th></tr></thead>
              <tbody>{posts.map((p) => (
                <tr key={p.id}><td><span className="muted">{p.platform}, {shortDay(p.date)}</span><br />{p.text}</td><td className="num">{n(p.views).toLocaleString()}</td><td className="num">{p.likes}</td><td className="num">{p.shares}</td><td className="num">{p.enquiries ?? '–'}</td></tr>
              ))}</tbody></table></div>
            <p className="small muted">Contacts are people who reached us from that post. Make more of what brings contacts, not only views.</p>
          </div>
        </section>
      </div>
    </div>
  )
}
