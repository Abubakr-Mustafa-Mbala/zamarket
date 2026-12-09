import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money, datetime } from '../../lib/format'
import { Loading, Empty, useToast } from '../../components/ui'
import { ENGINE, costPerPaid } from '../../lib/machine'

// The machine in one place:
//   Briefing   what every engine did in the last 24 hours, what needs you
//              today, costs, failures, and whether it ran on its own
//   Results    every paid sale traced to the engine that brought it, how we
//              know, ZaMarket's earnings (founders and finance only) and cost
const ENGINE_LINK = { discovery: '/admin/marketing/discovery', abm: '/admin/marketing/abm', find: '/admin/marketing/wanted', seo: '/admin/marketing/seo-engine', backlink: '/admin/marketing/seo-engine' }
const METHOD = { link: 'Opened our tracked link', lead: 'Lead we created', phone: 'Same phone number', search: 'From a search engine', landing: 'Search engine → landing page', article: 'Search engine → article', backlink: 'From a site that links to us' }
const ACTIVITY = {
  discovery: ['buyers found', 'contacted', 'became leads'],
  abm: ['businesses found', 'contacted', 'replied'],
  find: ['requests', 'got matches', 'became leads'],
  seo: ['visitors from search', null, 'enquiries'],
  backlink: ['live links', 'sites contacted', 'visits from them'],
}
const KIND = { order: 'Order', deal: 'Vehicle deal', lunch: 'Lunch plan' }
const STATUS = { ok: 'Done', partial: 'Partly done', no_results: 'Ran: nothing new', no_data: 'Ran: no data yet', skipped: 'Skipped', failed: 'Failed', timeout: 'Timed out', running: 'Running' }
const usd = (n) => `US$${Number(n || 0).toFixed(2)}`

export default function Briefing() {
  const toast = useToast()
  const { profile, seesMoney } = useAuth()
  const { search } = useLocation()
  const [tab, setTab] = useState(() => (['jobs', 'results'].includes(new URLSearchParams(search).get('tab')) ? new URLSearchParams(search).get('tab') : 'briefing'))
  const [days, setDays] = useState(30)
  const [day, setDay] = useState(null)
  const [busy, setBusy] = useState('')
  const [goal, setGoal] = useState(null)
  const { data, error, loading, reload } = useData(async () => {
    const [b, r, jobs, abm] = await Promise.all([
      supabase.rpc('get_briefing', { p_day: day }),
      supabase.rpc('acquisition_revenue', { p_days: days }),
      supabase.from('automation_jobs').select('*').order('key'),
      supabase.rpc('mk_abm_profiles'),
    ])
    for (const x of [b, r]) if (x.error) throw new Error(/does not exist|schema cache/i.test(x.error.message) ? 'Run SQL 50 in Supabase to switch this on.' : x.error.message)
    const stopped = (abm.data || []).filter((p) => p.status === 'active' && String(p.last_error || '').startsWith('Stopped: '))
    return { brief: b.data, rev: r.data || {}, jobs: jobs.data || [], stopped }
  }, [day, days])

  if (loading && !data) return <Loading />
  if (error) return <div className="card" role="alert"><strong>This could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>

  const act = async (fn, args, ok) => {
    setBusy(fn)
    const { error: e } = await supabase.rpc(fn, args)
    setBusy('')
    if (e) return toast(e.message, true)
    if (ok) toast(ok)
    reload()
  }
  const rev = data.rev
  const money_ = rev.can_see_earnings
  const t = rev.totals || {}
  const engines = rev.engines || []
  const b = data.brief
  const goalPct = money_ && Number(t.goal_zmw) > 0 ? Math.min(100, Math.round((Number(t.earnings_attributed_month || 0) / Number(t.goal_zmw)) * 100)) : null

  return (
    <div className="stack disc">
      <div className="wanted-stats">
        {money_ && <div><b>{money(t.earnings_attributed_month || 0, { whole: true })}</b><span>earned this month from the machine{t.goal_zmw ? ` (goal ${money(t.goal_zmw, { whole: true })}, ${goalPct}%)` : ''}</span></div>}
        <div><b>{t.attributed_paid_orders ?? 0} of {t.paid_orders ?? 0}</b><span>paid shop orders traced to an engine ({days} days)</span></div>
        {seesMoney && <div><b>{usd(t.cost_month_usd)}</b><span>spent this month (all engines, one limit)</span></div>}
      </div>
      {goalPct != null && <div className="disc-bar" aria-label={`Goal ${goalPct}%`}><span style={{ width: `${goalPct}%` }} /></div>}

      <div className="sr-kinds" role="tablist">
        {[['briefing', 'Daily briefing'], ['results', 'Results by engine'], ['jobs', 'Automatic jobs']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'briefing' && (!b
        ? <Empty title="No briefing yet">The first one is made at 06:00 Lusaka time and emailed to the founders. You can make one now.
            <p><button type="button" className="btn primary small" disabled={!!busy} onClick={() => act('briefing_now', {}, 'Briefing made.')}>{busy === 'briefing_now' ? 'Making…' : 'Make it now'}</button></p></Empty>
        : <div className="card stack">
            <div className="wanted-top">
              <b>{new Date(`${b.day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}</b>
              <span className="fm-actions">
                <select className="input" value={day || ''} onChange={(e) => setDay(e.target.value || null)} aria-label="Day">
                  <option value="">Latest</option>
                  {(b.days || []).map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
                <button type="button" className="btn small" disabled={!!busy} onClick={() => act('briefing_now', {}, 'Briefing updated.')}>{busy === 'briefing_now' ? 'Making…' : 'Make it now'}</button>
              </span>
            </div>
            <p className="small muted">Made {datetime(b.made_at)}. Emailed to the founders each morning (once email is switched on) and on the bell.</p>
            {data.stopped.length > 0 && <div className="stack-sm" role="status">
              {data.stopped.map((p) => <p key={p.id} className="small warn-text"><b>{p.name}</b> is not running. {p.last_error.slice(9)} <Link to="/admin/marketing/abm">Open ABM</Link></p>)}
            </div>}
            <pre className="brief-body">{b.body}</pre>
            <BriefingLinks d={b.data} />
          </div>)}

      {tab === 'results' && (
        <div className="stack">
          <div className="card stack">
            <div className="wanted-top">
              <b>What each engine brought in</b>
              <span className="fm-actions">
                <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period">
                  {[7, 30, 90, 180].map((d) => <option key={d} value={d}>Last {d} days</option>)}
                </select>
                <button type="button" className="btn small" disabled={!!busy} onClick={() => act('acq_recalculate', {}, 'Recalculated.')}>{busy === 'acq_recalculate' ? 'Working…' : 'Recalculate'}</button>
              </span>
            </div>
            <div className="disc-scroll"><table className="table"><thead><tr>
              <th>Engine</th><th>What it did</th><th>Sales traced</th><th>Paid</th><th>Sales value</th>{money_ && <th>ZaMarket earned</th>}{seesMoney && <><th>Cost</th><th>Cost per paid sale</th></>}
            </tr></thead><tbody>
              {engines.map((e) => {
                const a = e.activity || {}; const labels = ACTIVITY[e.engine] || []
                const cpp = costPerPaid(e.cost_usd, e.paid)
                return (
                  <tr key={e.engine}>
                    <td><Link to={ENGINE_LINK[e.engine]}>{ENGINE[e.engine] || e.engine}</Link></td>
                    <td className="small">{[['found', 0], ['contacted', 1], ['leads', 2]].filter(([k, i]) => labels[i] && a[k] != null).map(([k, i]) => `${a[k]} ${labels[i]}`).join(' · ') || '—'}</td>
                    <td>{e.conversions}</td><td>{e.paid}</td><td>{money(e.sales, { whole: true })}</td>
                    {money_ && <td>{money(e.earnings, { whole: true })}</td>}
                    {seesMoney && <>
                      <td>{usd(e.cost_usd)}</td>
                      <td>{cpp == null ? '—' : usd(cpp)}{cpp != null && rev.usd_zmw_rate ? <span className="tiny muted"> (≈{money(cpp * rev.usd_zmw_rate, { whole: true })})</span> : null}</td>
                    </>}
                  </tr>
                )
              })}
            </tbody></table></div>
            <p className="tiny muted">A sale is traced only with evidence: a tracked link from our message opened before ordering, a lead we created, the same phone number the buyer gave us first (90 days), or the first visit coming from a search engine or a site that links to us (30 days). Anything else stays untraced rather than guessed. Earnings are the sale less our cost, the seller's share and affiliate commission; until an order is settled they are an estimate. Costs are in US$ as charged by OpenAI (estimates); OpenStreetMap, Search Console and the page checks are free.</p>
          </div>

          <div className="card stack">
            <b>Latest traced sales</b>
            {(rev.recent || []).length === 0
              ? <p className="small muted">None yet. When an order, a vehicle deal or a lunch plan can be traced to an engine, it appears here with how we know.</p>
              : (rev.recent || []).map((c) => (
                <p key={`${c.kind}${c.number}`} className="small" style={{ margin: 0 }}>
                  <b>{KIND[c.kind]} #{c.number}</b> · {ENGINE[c.engine] || c.engine} · {METHOD[c.method] || c.method} · {money(c.sales, { whole: true })}
                  {money_ && c.earnings != null ? <> · earned {money(c.earnings, { whole: true })}{c.final ? '' : ' (estimate)'}</> : null}
                  {c.paid ? '' : ' · not paid yet'}<br /><span className="muted">{c.evidence} · {datetime(c.at)}</span>
                </p>))}
          </div>

          {profile?.role === 'founder' && (
            <form className="card stack sr-form" onSubmit={(e) => { e.preventDefault(); act('save_machine_goal', { p_goal: Number(goal?.goal ?? t.goal_zmw), p_rate: goal?.rate === '' ? null : Number(goal?.rate ?? rev.usd_zmw_rate ?? 0) || null }, 'Saved.') }}>
              <b>Goal and exchange rate</b>
              <div className="fm-actions">
                <label><span className="small">Monthly earnings goal (K)</span><input className="input" type="number" min="0" step="10" value={goal?.goal ?? t.goal_zmw ?? ''} onChange={(e) => setGoal({ ...goal, goal: e.target.value })} /></label>
                <label><span className="small">Kwacha per US$ (optional)</span><input className="input" type="number" min="0" step="0.01" value={goal?.rate ?? rev.usd_zmw_rate ?? ''} onChange={(e) => setGoal({ ...goal, rate: e.target.value })} placeholder="Leave empty" /></label>
                <button className="btn small primary">Save</button>
              </div>
              <p className="tiny muted">The rate is only used to show costs in kwacha beside earnings. Leave it empty and costs stay in US$.</p>
            </form>
          )}
        </div>
      )}

      {tab === 'jobs' && (
        <div className="card stack">
          <p className="small muted">Every automatic job, with its last attempt, last success and status. They run on Netlify's schedules (searches and page checks in a background worker, the rest inside the database), so they keep going with your phone and computer off. Lead discovery and ABM runs are listed in Lead discovery → Runs.</p>
          {data.jobs.map((j) => (
            <div key={j.key} className="wanted-top small">
              <span><b>{j.name}</b> <span className={`disc-pri ${['failed', 'timeout'].includes(j.last_status) ? 'disc-low' : 'disc-high'}`}>{STATUS[j.last_status] || 'Not run yet'}</span><br /><span className="muted">{j.last_attempt_at ? `last tried ${datetime(j.last_attempt_at)}` : 'not tried yet'}{j.last_ok_at ? ` · last worked ${datetime(j.last_ok_at)}` : ''}{j.last_error ? ` · problem: ${j.last_error}` : ''} · next {datetime(j.next_run_at)}</span></span>
              {['acq_attribute', 'content_discover', 'daily_briefing'].includes(j.key)
                ? <button type="button" className="btn small" disabled={!!busy} onClick={() => act('run_job_now', { p_key: j.key }, 'Done.')}>{busy === 'run_job_now' ? 'Running…' : 'Run now'}</button>
                : <Link className="btn small ghost" to="/admin/marketing/seo-engine">Open</Link>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// Straight to the work the briefing points at.
function BriefingLinks({ d }) {
  const t = d?.today || {}
  const items = [
    [t.strong_buyers_count, 'strong buyers', '/admin/marketing/discovery'],
    [t.tier1_ready_count, 'Tier 1 businesses', '/admin/marketing/abm'],
    [t.matches_to_tell, 'buyers with a match', '/admin/marketing/wanted'],
    [t.pages_to_review, 'pages to review', '/admin/marketing/seo-engine'],
    [d?.engines?.content?.open, 'content ideas', '/admin/marketing/seo-engine?tab=content'],
  ].filter(([n]) => Number(n) > 0)
  if (!items.length) return null
  return <div className="sr-kinds">{items.map(([n, l, to]) => <Link key={l} className="lp-chip" to={to}>{n} {l}</Link>)}</div>
}
