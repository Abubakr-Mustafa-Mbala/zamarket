import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { useData } from '../../lib/useData'
import { money, num } from '../../lib/format'
import { WORKSPACES, HELP, searchTools } from '../../lib/marketingTools'
import { inqLabel } from '../../lib/inquiries'
import { whenText } from '../../lib/notifications'
import { flowStages, channelShares, jobState, greeting, niceMax } from '../../lib/command'
import GIcon from '../../components/GrowthIcons'
import DailyHundred from './DailyHundred'
import '../../command.css'

// Marketing & Growth: the command centre.
// One screen that answers, in this order: how are we doing today, what is
// moving through the machine, what is the machine doing right now, what needs
// me, and where is every tool (six desks, each tool in one place).

const safe = (p) => p.then((r) => (r && !r.error ? r.data : null), () => null)

export default function Command() {
  const { profile, seesMoney } = useAuth()
  const navigate = useNavigate()
  const [find, setFind] = useState('')
  const { data, loading, reload } = useData(async () => {
    const [inq, sales, acc, leads, reqs, jobs, notes] = await Promise.all([
      safe(supabase.rpc('inquiries_report', { p_days: 14 })),
      safe(supabase.rpc('mk_sales', { p_days: 14 })),
      safe(supabase.from('business_accounts').select('stage').limit(5000)),
      safe(supabase.from('leads').select('stage,next_follow_up').limit(5000)),
      safe(supabase.from('buyer_requests').select('status,seen_at').eq('status', 'open').limit(2000)),
      safe(supabase.from('automation_jobs').select('key,name,enabled,last_status,last_ok_at,last_attempt_at,next_run_at,running_until').order('name')),
      safe(supabase.rpc('notif_list', { p_limit: 6 })),
    ])
    return { inq, sales, acc: acc || [], leads: leads || [], reqs: reqs || [], jobs: jobs || [], notes: notes?.items || [] }
  }, [])
  const ok = (t) => seesMoney || !t.money
  // a link to one desk (from a tool page's breadcrumb) scrolls to it
  useEffect(() => {
    const id = window.location.hash.slice(1)
    if (id) setTimeout(() => document.getElementById(id)?.scrollIntoView({ block: 'start' }), 60)
  }, [])
  const found = useMemo(() => searchTools(find).filter(ok), [find, seesMoney]) // eslint-disable-line react-hooks/exhaustive-deps

  const d = data || {}
  const inq = d.inq || {}
  const sales = d.sales || {}
  const daily = inq.daily || []
  const goal = Number(inq.goal || 5)
  const today = new Date().toISOString().slice(0, 10)
  const dueToday = (d.leads || []).filter((l) => ['new', 'contacted', 'engaged'].includes(l.stage) && l.next_follow_up && l.next_follow_up <= today).length
  const newRequests = (d.reqs || []).filter((r) => !r.seen_at).length
  const lanes = flowStages(d.acc || [], d.leads || [], Number(inq.total || 0))
  const shares = channelShares(inq.channels || [])
  const running = (d.jobs || []).filter((j) => jobState(j).key === 'running').length
  const failing = (d.jobs || []).filter((j) => jobState(j).key === 'failed').length
  const lastOk = (d.jobs || []).map((j) => j.last_ok_at).filter(Boolean).sort().pop()
  const salesDaily = sales.daily || []
  const first = String(profile?.full_name || '').split(' ')[0]

  return (
    <div className="cc">
      <header className="cc-head">
        <div className="cc-hello">
          <span className="cc-eyebrow">Marketing &amp; Growth</span>
          <h1>{greeting()}{first ? `, ${first}` : ''}</h1>
          <p className={`cc-live ${failing ? 'warn' : running ? 'busy' : 'ok'}`} role="status">
            <span className="cc-pulse" aria-hidden />
            {failing ? `${failing} automatic job${failing === 1 ? '' : 's'} need${failing === 1 ? 's' : ''} attention`
              : running ? `The machine is working: ${running} job${running === 1 ? '' : 's'} running now`
                : lastOk ? `The machine is running · last finished ${whenText(lastOk).toLowerCase()}` : 'The machine is waiting for its first run'}
          </p>
        </div>
        <div className="cc-search">
          <GIcon name="search" size={18} />
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a tool: video, leads, coupons, Google…" aria-label="Find a marketing tool" />
          {find && (
            <div className="cc-found" role="listbox">
              {found.length ? found.slice(0, 7).map((t) => (
                <Link key={t.key} to={t.to} className="cc-found-row" onClick={() => setFind('')}><GIcon name={t.icon} size={18} /><span><b>{t.name}</b><small>{t.desc}</small></span></Link>
              )) : <p className="cc-note">Nothing matches “{find}”.</p>}
            </div>
          )}
        </div>
      </header>

      {/* 0. What to do today */}
      <DailyHundred />

      {/* 1. How we are doing */}
      <section className="cc-kpis" aria-label="Today at a glance">
        <Kpi to="/admin/marketing/inquiries" icon="chart" label="Inquiries today" value={loading && !data ? '…' : num(inq.today || 0)} of={`goal ${goal}`}
          meter={Math.min(1, Number(inq.today || 0) / goal)} spark={daily.map((x) => Number(x.total || 0))} />
        <Kpi to="/admin/marketing/sales" icon="cart" label="Orders, last 14 days" value={num(sales.orders || 0)} of={money(sales.sales || 0, { whole: true })}
          spark={salesDaily.map((x) => Number(x.orders || 0))} />
        <Kpi to="/admin/marketing/today" icon="calendar" label="Follow-ups due today" value={num(dueToday)} of={dueToday ? 'do these first' : 'all done'} tone={dueToday ? 'hot' : ''} />
        <Kpi to="/admin/marketing/wanted" icon="search" label="Buyer requests open" value={num((d.reqs || []).length)} of={newRequests ? `${newRequests} not yet seen` : 'all seen'} tone={newRequests ? 'hot' : ''} />
      </section>

      {/* 2. Inquiries and where they come from */}
      <section className="cc-row two">
        <div className="cc-card">
          <div className="cc-card-head"><h2>Inquiries per day</h2><Link to="/admin/marketing/inquiries">Open</Link></div>
          <Bars rows={daily.map((x) => ({ key: x.day, label: new Date(`${x.day}T12:00:00`).getDate(), value: Number(x.total || 0), title: `${new Date(`${x.day}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}: ${x.total || 0} inquir${Number(x.total) === 1 ? 'y' : 'ies'}` }))} goal={goal} unit="inquiries" />
          <p className="cc-foot">{num(inq.total || 0)} in the last 14 days. Dashed line: the daily goal of {goal}.</p>
        </div>
        <div className="cc-card">
          <div className="cc-card-head"><h2>Where they come from</h2><span className="cc-muted">14 days</span></div>
          {shares.length === 0
            ? <p className="cc-empty">No inquiries yet. They appear here by source as soon as people tap WhatsApp, call or send a request.</p>
            : <>
                <div className="cc-share" role="img" aria-label={shares.map((s) => `${inqLabel(s.channel)} ${s.n}`).join(', ')}>
                  {shares.map((s) => <span key={s.channel} className={`s${s.slot}`} style={{ flexGrow: s.n }} title={`${inqLabel(s.channel)}: ${s.n}`} />)}
                </div>
                <ul className="cc-meters">
                  {shares.map((s) => (
                    <li key={s.channel}>
                      <span className="cc-meter-name"><i className={`s${s.slot}`} aria-hidden />{inqLabel(s.channel)}</span>
                      <span className="cc-meter-bar"><span className={`s${s.slot}`} style={{ width: `${Math.max(3, s.pct)}%` }} /></span>
                      <span className="cc-meter-n">{s.n}<small> · {Math.round(s.pct)}%</small></span>
                    </li>
                  ))}
                </ul>
              </>}
        </div>
      </section>

      {/* 3. The flow: what is moving through the machine */}
      <section className="cc-card cc-flow-card">
        <div className="cc-card-head"><h2>The flow</h2><span className="cc-muted">from first contact to customer</span></div>
        {lanes.map((lane) => (
          <div key={lane.key} className="cc-lane">
            <div className="cc-lane-name"><GIcon name={lane.icon} size={18} /><span>{lane.name}</span></div>
            <ol className="cc-stages">
              {lane.stages.map((s, i) => (
                <li key={s.key} className={`cc-stage ${s.n ? 'has' : ''} ${i === lane.stages.length - 1 ? 'last' : ''}`}>
                  <Link to={s.to}>
                    <b>{num(s.n)}</b>
                    <span>{s.label}</span>
                  </Link>
                  {i < lane.stages.length - 1 && <span className={`cc-pipe ${s.n ? 'moving' : ''}`} aria-hidden><span /></span>}
                </li>
              ))}
            </ol>
          </div>
        ))}
      </section>

      {/* 4. The machine at work, and what needs me */}
      <section className="cc-row two">
        <div className="cc-card">
          <div className="cc-card-head"><h2>The machine at work</h2><Link to="/admin/marketing/briefing?tab=jobs">All jobs</Link></div>
          {(d.jobs || []).filter((j) => j.key !== 'daily_briefing').length === 0
            ? <p className="cc-empty">No automatic jobs yet.</p>
            : <ul className="cc-jobs">
                {(d.jobs || []).filter((j) => j.key !== 'daily_briefing').map((j) => { const s = jobState(j); return (
                  <li key={j.key} className={`cc-job ${s.key}`}>
                    <span className="cc-job-dot" aria-hidden />
                    <span className="cc-job-name">{j.name}</span>
                    <span className="cc-job-state">{s.label}</span>
                  </li>
                ) })}
              </ul>}
        </div>
        <div className="cc-card">
          <div className="cc-card-head"><h2>Needs you</h2><button type="button" className="cc-linkbtn" onClick={() => navigate('?bell=1')}>All notifications</button></div>
          {(d.notes || []).filter((n) => !n.read).length === 0
            ? <p className="cc-empty">Nothing new. New inquiries, requests, applications and approvals appear here.</p>
            : <ul className="cc-needs">
                {(d.notes || []).filter((n) => !n.read).slice(0, 5).map((n) => (
                  <li key={n.id} className={n.tone}>
                    <Link to={n.link || '#'} onClick={() => supabase.rpc('notif_read', { p_ids: [n.id] }).then(() => {}, () => {})}>
                      <b>{n.title}</b>
                      {n.body && <small>{n.body}</small>}
                      <time dateTime={n.at}>{whenText(n.at)}</time>
                    </Link>
                  </li>
                ))}
              </ul>}
          <button type="button" className="cc-refresh" onClick={reload}>Refresh</button>
        </div>
      </section>

      {/* 5. Every tool, each in one place */}
      <section aria-label="Desks" id="desks">
        <div className="cc-section-title"><h2>Desks</h2><span className="cc-muted">every tool, each in one place</span></div>
        <div className="cc-desks">
          {WORKSPACES.map((w) => (
            <article key={w.key} id={`desk-${w.key}`} className={`cc-desk tone-${w.tone}`}>
              <div className="cc-desk-head">
                <span className="cc-desk-ico"><GIcon name={w.icon} size={22} /></span>
                <span><b>{w.name}</b><small>{w.blurb}</small></span>
              </div>
              <ul>
                {w.tools.filter(ok).map((t) => (
                  <li key={t.key}><Link to={t.to} title={t.desc}><GIcon name={t.icon} size={16} /><span>{t.name}</span><GIcon name="chevron" size={14} /></Link></li>
                ))}
              </ul>
            </article>
          ))}
        </div>
        <div className="cc-help">
          {HELP.map((t) => <Link key={t.key} to={t.to}><GIcon name="book" size={16} />{t.name}</Link>)}
        </div>
      </section>
    </div>
  )
}

function Kpi({ to, icon, label, value, of, meter, spark, tone = '' }) {
  return (
    <Link to={to} className={`cc-kpi ${tone}`}>
      <span className="cc-kpi-top"><GIcon name={icon} size={18} /><span>{label}</span></span>
      <span className="cc-kpi-value">{value}</span>
      <span className="cc-kpi-of">{of}</span>
      {meter != null && <span className="cc-kpi-meter" aria-hidden><span style={{ width: `${Math.round(meter * 100)}%` }} /></span>}
      {spark && spark.length > 1 && <Spark values={spark} />}
    </Link>
  )
}

function Spark({ values }) {
  const max = Math.max(1, ...values)
  const w = 120; const h = 28
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 2 - (v / max) * (h - 4)).toFixed(1)}`).join(' ')
  return <svg className="cc-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden><polyline points={pts} /></svg>
}

// Single-series bars with a goal line and a hover tooltip.
function Bars({ rows, goal, unit }) {
  const [hover, setHover] = useState(null)
  if (!rows.length) return <p className="cc-empty">No data yet.</p>
  const top = niceMax(Math.max(goal || 0, ...rows.map((r) => r.value)))
  const H = 160; const W = 100 / rows.length
  const y = (v) => H - (v / top) * H
  return (
    <div className="cc-bars" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" role="img" aria-label={`${unit} per day, highest ${Math.max(...rows.map((r) => r.value))}`}>
        {[0.5, 1].map((f) => <line key={f} className="cc-grid" x1="0" x2="100" y1={y(top * f)} y2={y(top * f)} vectorEffect="non-scaling-stroke" />)}
        {rows.map((r, i) => {
          const hgt = Math.max(r.value ? 2 : 0, H - y(r.value))
          return (
            <g key={r.key} onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0}>
              <rect className="cc-hit" x={i * W} y="0" width={W} height={H} />
              <rect className={`cc-bar ${r.value >= goal && goal ? 'hit' : ''} ${hover === i ? 'on' : ''}`} x={i * W + W * 0.18} width={W * 0.64} y={H - hgt} height={hgt} rx="1.2" />
            </g>
          )
        })}
        {goal ? <line className="cc-goal" x1="0" x2="100" y1={y(goal)} y2={y(goal)} vectorEffect="non-scaling-stroke" /> : null}
      </svg>
      <div className="cc-axis">{rows.map((r, i) => <span key={r.key} className={i % 2 && rows.length > 10 ? 'skip' : ''}>{r.label}</span>)}</div>
      <span className="cc-ytop">{top}</span>
      {hover != null && <div className="cc-tip" style={{ left: `${Math.min(86, Math.max(14, (hover + 0.5) * W))}%` }}>{rows[hover].title}</div>}
    </div>
  )
}
