import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { money, datetime, date } from '../../lib/format'
import { prettyPhone, waNumber } from '../../lib/phone'
import { Loading, useToast } from '../../components/ui'
import { inqLabel, PAID, setupSteps, barHeights, perInquiry } from '../../lib/inquiries'
import { useAuth } from '../../lib/auth'

// Inquiries: the number to grow. One screen for every morning:
//   how many people asked yesterday and today, and where they came from;
//   what each channel cost per inquiry (ads) and what it sold;
//   who to call or message today;
//   how our Facebook and Instagram posts did.
// An inquiry = one person who tapped WhatsApp, tapped call, or sent a Find my
// car / product request (once per person per day), plus the WhatsApp chats
// Meta reports its ads started.
const WHEN = { now: 'Now', month: 'This month', quarter: 'In 3 months', looking: 'Just looking' }

async function callDiscover(body) {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Please sign in again.')
  let r
  try { r = await fetch('/api/discover', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }) } catch { throw new Error('Could not reach the server. Check your connection.') }
  const out = await r.json().catch(() => null)
  if (!out) throw new Error('This is not deployed yet.')
  if (!r.ok) throw new Error(out.error || 'It did not work. Try again.')
  return out
}

export default function Inquiries() {
  const toast = useToast()
  const { seesMoney } = useAuth()
  const [days, setDays] = useState(14)
  const [busy, setBusy] = useState('')
  const [spend, setSpend] = useState({ day: new Date().toISOString().slice(0, 10), amount: '', clicks: '' })
  const [goal, setGoal] = useState('')
  const { data: r, error, loading, reload } = useData(async () => {
    const { data, error: e } = await supabase.rpc('inquiries_report', { p_days: days })
    if (e) throw new Error(/does not exist|schema cache/i.test(e.message) ? 'Run SQL 54 in Supabase to switch this on.' : e.message)
    return data
  }, [days])

  if (loading && !r) return <Loading />
  if (error) return <div className="card" role="alert"><strong>This could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>

  const heights = barHeights(r.daily, r.goal)
  const steps = setupSteps(r).filter((x) => seesMoney || !['rate', 'google'].includes(x.key))
  const todo = steps.filter((s) => !s.done)
  const adSpend = (r.channels || []).filter((c) => PAID.has(c.channel)).reduce((t, c) => t + Number(c.spend || 0), 0)
  const adInq = (r.channels || []).filter((c) => PAID.has(c.channel)).reduce((t, c) => t + Number(c.inquiries || 0), 0)
  const social = r.social || {}

  const logSpend = async (e) => {
    e.preventDefault()
    const amount = Number(spend.amount)
    if (!(amount > 0)) return toast('Enter the amount in kwacha', true)
    setBusy('spend')
    const { error: err } = await supabase.from('marketing_spend').insert({ source: 'google_ad', spent_on: spend.day, amount, clicks: Number(spend.clicks) || 0, notes: 'Google Ads (logged by hand)' })
    setBusy('')
    if (err) return toast(err.message, true)
    toast('Google Ads spend saved')
    setSpend({ ...spend, amount: '', clicks: '' })
    reload()
  }
  const saveGoal = async (e) => {
    e.preventDefault()
    setBusy('goal')
    const { error: err } = await supabase.rpc('save_inquiries_goal', { p_goal: Number(goal) || r.goal })
    setBusy('')
    if (err) return toast(err.message, true)
    toast('Daily goal saved'); setGoal(''); reload()
  }
  const syncMeta = async () => {
    setBusy('meta')
    try { await callDiscover({ action: 'job', key: 'meta_sync' }); toast('Reading Facebook and Instagram. Refresh in a minute.') } catch (err) { toast(err.message, true) }
    setBusy('')
  }

  return (
    <div className="stack disc">
      <div className="wanted-stats">
        <div><b>{r.today} <small className="muted">/ {r.goal}</small></b><span>contact signals today (goal {r.goal} a day)</span></div>
        <div><b>{r.yesterday}</b><span>yesterday</span></div>
        {seesMoney
          ? <div><b>{adInq ? money(perInquiry(adSpend, adInq), { whole: true }) : '—'}</b><span>{adSpend ? `cost per contact signal from ads (${money(adSpend, { whole: true })} spent, ${days} days)` : 'cost per contact signal from ads (no ad spend yet)'}</span></div>
          : <div><b>{adInq}</b><span>from ads in {days} days</span></div>}
      </div>

      <div className="card stack">
        <div className="wanted-top">
          <b>Contact signals per day</b>
          <span className="fm-actions">
            <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
              {[7, 14, 30, 60, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
            </select>
          </span>
        </div>
        <div className="inq-bars" role="img" aria-label={`Contact signals per day, ${r.total} in ${days} days`}>
          {(r.daily || []).map((d, i) => (
            <div key={d.day} className="inq-bar" title={`${date(d.day)}: ${d.total}${Object.keys(d.by || {}).length ? ' — ' + Object.entries(d.by).map(([k, v]) => `${inqLabel(k)} ${v}`).join(', ') : ''}`}>
              <span className="inq-n">{d.total || ''}</span>
              <span className={`inq-fill${d.total >= r.goal ? ' hit' : ''}`} style={{ height: `${Math.max(heights[i], d.total ? 4 : 0)}%` }} />
              <span className="inq-day">{new Date(`${d.day}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric' })}</span>
            </div>
          ))}
        </div>
        <p className="small muted">{r.total} contact signals in {days} days. Website taps and submitted requests are counted once per browser per day. Meta conversations are added separately and may overlap.</p>
      </div>

      <div className="card stack">
        <b>{seesMoney ? 'Where they came from, and what it cost' : 'Where they came from'}</b>
        <div className="disc-scroll"><table className="table"><thead><tr>
          <th>Channel</th><th>Contact signals</th><th>Paid orders</th>{r.can_see_money && <th>Sales</th>}{seesMoney && <><th>Spend</th><th>Per signal</th><th>Per paid order</th></>}
        </tr></thead><tbody>
          {(r.channels || []).length === 0 && <tr><td colSpan={7} className="muted">No inquiries yet in this period.</td></tr>}
          {(r.channels || []).map((c) => (
            <tr key={c.channel}>
              <td>{inqLabel(c.channel)}{PAID.has(c.channel) && <span className="badge small"> paid</span>}{c.chats_from_ads > 0 && <div className="tiny muted">{c.chats_from_ads} WhatsApp chats started by the ads</div>}</td>
              <td>{c.inquiries}</td><td>{c.orders}</td>
              {r.can_see_money && <td>{money(c.revenue || 0, { whole: true })}</td>}
              {seesMoney && <>
                <td>{c.spend != null ? money(c.spend, { whole: true }) : '—'}</td>
                <td>{c.per_inquiry != null ? money(c.per_inquiry, { whole: true }) : '—'}</td>
                <td>{c.per_order != null ? money(c.per_order, { whole: true }) : '—'}</td>
              </>}
            </tr>
          ))}
        </tbody></table></div>
      </div>

      <div className="card stack">
        <div className="wanted-top"><b>Call or message today</b><Link className="small" to="/admin/marketing/wanted">All buyer requests</Link></div>
        {(r.to_call || []).length === 0 && <p className="small muted">No open requests in the last 14 days.</p>}
        <ul className="inq-list">
          {(r.to_call || []).map((x) => (
            <li key={x.id} className={x.seen ? '' : 'new'}>
              <div>
                <b>{x.name || 'Buyer'}</b>{!x.seen && <span className="badge small"> new</span>}
                <div className="small">{x.wants || (x.kind === 'car' ? 'A car' : 'A product')}{x.budget ? ` · up to ${money(x.budget, { whole: true })}` : ''}{x.location ? ` · ${x.location}` : ''}{x.when ? ` · ${WHEN[x.when] || x.when}` : ''}</div>
                <div className="tiny muted">{datetime(x.at)} · {x.matches ? `${x.matches} matching listing${x.matches === 1 ? '' : 's'}` : 'nothing matches yet'}</div>
              </div>
              {x.phone && <span className="fm-actions">
                <a className="btn small primary" href={`https://wa.me/${waNumber(x.phone)}?text=${encodeURIComponent(`Hi ${x.name || ''}, this is ZaMarket about the ${x.wants || 'request'} you asked for.`.replace('Hi ,', 'Hi,'))}`} target="_blank" rel="noreferrer">WhatsApp</a>
                <a className="btn small" href={`tel:${x.phone}`}>{prettyPhone(x.phone)}</a>
              </span>}
            </li>
          ))}
        </ul>
        {r.followups_count > 0 && <>
          <div className="wanted-top"><b>Follow-ups due ({r.followups_count})</b><Link className="small" to="/admin/marketing/leads">Leads</Link></div>
          <ul className="inq-list">
            {(r.followups || []).map((l) => (
              <li key={l.id}>
                <div><b>{l.name || 'Lead'}</b><div className="small">{l.interest || l.stage} · due {date(l.due)}</div></div>
                {l.phone && <span className="fm-actions"><a className="btn small primary" href={`https://wa.me/${waNumber(l.phone)}`} target="_blank" rel="noreferrer">WhatsApp</a><a className="btn small" href={`tel:${l.phone}`}>Call</a></span>}
              </li>
            ))}
          </ul>
        </>}
      </div>

      <div className="card stack">
        <div className="wanted-top">
          <b>Facebook and Instagram posts (last 30 days)</b>
          <span className="fm-actions"><button type="button" className="btn small" disabled={!!busy} onClick={syncMeta}>{busy === 'meta' ? 'Starting…' : social.state === 'ready' ? 'Sync now' : 'Check the connection'}</button></span>
        </div>
        {social.state !== 'ready'
          ? <p className="small muted">{social.error ? <span className="warn-text">Last try: {social.error}. </span> : null}Not connected yet. Once META_ACCESS_TOKEN is on Netlify, your Page's and Instagram's posts (reach, views, likes, shares) and your Meta ad spend arrive here every 6 hours. Only your own accounts are read.</p>
          : <>
              <p className="small muted">{[social.page && `Page: ${social.page}`, social.instagram && `Instagram: @${social.instagram}`, social.ad_account && `Ads: ${social.ad_account}`].filter(Boolean).join(' · ')}{social.ok_at ? ` · last read ${datetime(social.ok_at)}` : ''}</p>
              {Object.entries(social.parts || {}).filter(([, v]) => !String(v).startsWith('ok') && !String(v).startsWith('Not connected')).map(([k, v]) => <p key={k} className="small warn-text">{k === 'ads_currency' ? '' : `${k}: `}{v}</p>)}
              {social.error && <p className="small warn-text">{social.error}</p>}
              <div className="disc-scroll"><table className="table"><thead><tr><th>Post</th><th>Views</th><th>Reach</th><th>Likes</th><th>Shares</th><th>Saves</th></tr></thead><tbody>
                {(r.posts || []).length === 0 && <tr><td colSpan={6} className="muted">No posts in the last 30 days.</td></tr>}
                {(r.posts || []).map((p) => (
                  <tr key={p.id}>
                    <td><span className="tiny muted">{p.platform === 'instagram' ? 'Instagram' : 'Facebook'} · {date(p.posted_at)}</span><div className="small">{p.url ? <a href={p.url} target="_blank" rel="noreferrer">{p.caption || '(no caption)'}</a> : (p.caption || '(no caption)')}</div></td>
                    <td>{p.views ?? '—'}</td><td>{p.reach ?? '—'}</td><td>{p.likes ?? '—'}</td><td>{p.shares ?? '—'}</td><td>{p.saves ?? '—'}</td>
                  </tr>
                ))}
              </tbody></table></div>
              <p className="tiny muted">Make more of what gets the most views and shares. To see which post brought inquiries, put a tagged link in it (Campaign launchpad adds src=facebook or src=instagram).</p>
            </>}
      </div>

      <div className="card stack">
        <b>Set-up {todo.length ? `(${steps.length - todo.length} of ${steps.length} done)` : '(all done)'}</b>
        <ol className="inq-steps">
          {steps.map((s) => (
            <li key={s.key} className={s.done ? 'done' : ''}>
              <b>{s.done ? '✓ ' : ''}{s.title}</b>
              {!s.done && <div className="small muted">{s.how}{s.link && <> <Link to={s.link}>Open</Link></>}</div>}
            </li>
          ))}
        </ol>
        <div className="inq-forms">
          {seesMoney && <form className="stack sr-form" onSubmit={logSpend}>
            <b className="small">Log Google Ads spend</b>
            <label><span className="small">Date (or the last day of the week)</span><input className="input" type="date" value={spend.day} onChange={(e) => setSpend({ ...spend, day: e.target.value })} /></label>
            <label><span className="small">Amount in kwacha</span><input className="input" type="number" min="0" step="0.01" value={spend.amount} onChange={(e) => setSpend({ ...spend, amount: e.target.value })} placeholder="e.g. 81" /></label>
            <label><span className="small">Clicks (optional)</span><input className="input" type="number" min="0" value={spend.clicks} onChange={(e) => setSpend({ ...spend, clicks: e.target.value })} /></label>
            <button className="btn small primary" disabled={!!busy}>{busy === 'spend' ? 'Saving…' : 'Save spend'}</button>
          </form>}
          <form className="stack sr-form" onSubmit={saveGoal}>
            <b className="small">Daily inquiry goal</b>
            <label><span className="small">Inquiries a day</span><input className="input" type="number" min="1" max="1000" value={goal} placeholder={String(r.goal)} onChange={(e) => setGoal(e.target.value)} /></label>
            <button className="btn small" disabled={!!busy || !goal}>{busy === 'goal' ? 'Saving…' : 'Save goal'}</button>
          </form>
        </div>
      </div>
    </div>
  )
}
