import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import '../../daily-hundred.css'

// Today's growth checklist, built on the Rule of 100: post on every channel,
// then make 100 reach-outs yourself. Customer Finder logs count by themselves.
const POSTS = [['post_status', 'WhatsApp Status'], ['post_facebook', 'Facebook'], ['post_instagram', 'Instagram'], ['post_tiktok', 'TikTok'], ['post_youtube', 'YouTube Shorts']]
const REACH = [
  ['calls', 'Calls to offices', 'Start with Business accounts → To do today.'],
  ['visits', 'Office visits', 'Walk in with the printed menu. Ask for whoever arranges staff lunch.'],
  ['dms', 'Messages to businesses', 'WhatsApp, Facebook or Instagram messages to offices and shops.'],
  ['warm', 'Comments and replies', 'Reply to every comment and DM, and leave useful comments on Lusaka pages and groups.'],
]
export const GOAL = 100

export default function DailyHundred() {
  const [busy, setBusy] = useState('')
  const { data, error, reload } = useData(async () => {
    const { data: d, error: e } = await supabase.rpc('my_today')
    if (e) throw new Error(/does not exist|schema cache/i.test(e.message) ? 'Run SQL 65 in Supabase to switch on the daily checklist.' : e.message)
    return d
  }, [])
  if (error) return <section className="dh card"><p className="small muted">{error}</p></section>
  if (!data) return <section className="dh dh-loading" aria-busy="true" />
  const m = data.manual || {}
  const a = data.auto || {}
  const logged = (a.warm_logged || 0) + (a.office_logged || 0)
  const mine = REACH.reduce((t, [k]) => t + (m[k] || 0), 0) + logged
  const posted = POSTS.filter(([k]) => m[k]).length
  const pct = Math.min(1, mine / GOAL)
  const bump = async (key, delta) => {
    setBusy(key)
    const { error: e } = await supabase.rpc('bump_daily_action', { p_key: key, p_delta: delta })
    setBusy('')
    if (!e) reload()
  }
  const week = data.week || []
  const top = Math.max(GOAL, ...week.map((w) => w.total))
  return (
    <section className="dh" aria-label="Today's growth checklist">
      <div className="dh-head">
        <div className="dh-ring" role="img" aria-label={`${mine} of ${GOAL} reach-outs today`}>
          <svg viewBox="0 0 36 36" aria-hidden><circle cx="18" cy="18" r="15.5" className="bg" /><circle cx="18" cy="18" r="15.5" className="fg" strokeDasharray={`${pct * 97.4} 97.4`} /></svg>
          <b>{mine}</b><small>of {GOAL}</small>
        </div>
        <div className="dh-title">
          <span className="dh-eyebrow">Today's growth checklist</span>
          <h2>{mine >= GOAL && posted === POSTS.length ? 'Done for today. Same again tomorrow.' : mine >= GOAL ? 'You hit 100 reach-outs. Now post everywhere.' : `${GOAL - mine} reach-outs to go${posted < POSTS.length ? `, and ${POSTS.length - posted} channel${POSTS.length - posted === 1 ? '' : 's'} to post on` : ''}`}</h2>
          <p>Post on every channel, then make 100 reach-outs yourself. Every day, for 100 days. Results come from volume: the replies follow the reach-outs.</p>
        </div>
        <div className="dh-week" role="img" aria-label="Reach-outs in the last 7 days">
          {week.map((w) => <span key={w.day} title={`${new Date(`${w.day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric' })}: ${w.total}`}><i style={{ height: `${Math.max(4, (w.total / top) * 100)}%` }} className={w.total >= GOAL ? 'hit' : ''} /><small>{new Date(`${w.day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'narrow' })}</small></span>)}
        </div>
      </div>

      <div className="dh-grid">
        <div className="dh-box">
          <div className="dh-box-head"><b>1. Post today</b><span>{posted}/{POSTS.length}</span></div>
          <p className="dh-hint">One short video or the menu photo, on every channel, each with its own link from Campaign links.</p>
          <div className="dh-posts">
            {POSTS.map(([k, label]) => (
              <button key={k} type="button" className={m[k] ? 'on' : ''} aria-pressed={!!m[k]} disabled={busy === k} onClick={() => bump(k, m[k] ? 0 : 1)}>
                <span className="dh-tick" aria-hidden>{m[k] ? '✓' : ''}</span>{label}
              </button>
            ))}
          </div>
          <div className="dh-links"><Link to="/admin/videos">Video maker</Link><Link to="/admin/studio">Creative studio</Link><Link to="/admin/marketing/campaigns">Campaign links</Link></div>
        </div>

        <div className="dh-box">
          <div className="dh-box-head"><b>2. Reach out</b><span>{mine}/{GOAL}</span></div>
          <ul className="dh-reach">
            {REACH.map(([k, label, hint]) => (
              <li key={k}>
                <span className="dh-reach-name"><b>{label}</b><small>{hint}</small></span>
                <span className="dh-count">
                  <button type="button" aria-label={`One fewer: ${label}`} disabled={!m[k] || busy === k} onClick={() => bump(k, -1)}>−</button>
                  <b>{m[k] || 0}</b>
                  <button type="button" aria-label={`One more: ${label}`} disabled={busy === k} onClick={() => bump(k, 1)}>+1</button>
                  <button type="button" aria-label={`Five more: ${label}`} disabled={busy === k} onClick={() => bump(k, 5)}>+5</button>
                </span>
              </li>
            ))}
            <li className="auto">
              <span className="dh-reach-name"><b>Logged in Customer Finder</b><small>Counted by itself each time you tap what happened after a call or message.</small></span>
              <span className="dh-count"><b>{logged}</b></span>
            </li>
          </ul>
          <p className="dh-hint">Not counted in your 100: {a.emails || 0} automatic email{a.emails === 1 ? '' : 's'} to offices went out today on their own.</p>
        </div>
      </div>
    </section>
  )
}
