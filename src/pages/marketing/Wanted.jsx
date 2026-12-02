import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useOpenParam } from '../../lib/useOpenParam'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { money, datetime } from '../../lib/format'
import { Loading, Empty, useToast } from '../../components/ui'
import { waNumber, prettyPhone } from '../../lib/phone'

// What buyers asked for (Find my car / Find my product), what matched, and
// what nobody has yet. Three jobs on one screen:
//   Tell them     a listing that matches someone's request: one tap opens
//                 WhatsApp with the message written; you mark it told after.
//   Demand        what people want that we don't have, grouped, so you know
//                 what to source (cars to ask your dealers for, products to find).
//   Requests      every request, newest first, to read, close or reopen.
// Nothing here sends a message by itself: WhatsApp opens for you to send.
const WHEN = { now: 'Buying now', month: 'This month', quarter: 'In 3 months', looking: 'Just looking' }
const STATUS = { open: 'Open', fulfilled: 'Bought', closed: 'Closed', expired: 'Expired' }

function summary(r) {
  if (r.kind === 'car') {
    const what = [r.make, r.model, r.body].filter(Boolean).join(' ') || 'A car'
    return [what, r.year_min ? `${r.year_min}+` : '', r.transmission, r.fuel, r.budget_max ? `up to ${money(r.budget_max)}` : ''].filter(Boolean).join(' · ')
  }
  return [r.wants, r.budget_max ? `up to ${money(r.budget_max)}` : ''].filter(Boolean).join(' · ')
}
function waText(r, p) {
  const first = String(r.name || '').trim().split(/\s+/)[0] || 'there'
  return `Hi ${first}, it's ZaMarket. You asked us to look out for ${r.kind === 'car' ? 'a car' : 'something'} for you (${summary(r)}). This one has just been listed: ${p.name}, ${money(p.price)}. Have a look: https://zamarket.shop/p/${p.slug}\n\nWould you like more photos or to arrange a viewing?`
}
// Demand groups: the same car (make + model, or body type) or the same main words.
function groupKey(r) {
  if (r.kind === 'car') return `car|${(r.make || '').toLowerCase()}|${(r.model || (r.make ? '' : r.body) || '').toLowerCase()}`
  const words = String(r.wants || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter((w) => w.length > 3).slice(0, 2)
  return `product|${words.join(' ')}`
}

export default function Wanted() {
  const toast = useToast()
  const [tab, setTab] = useState('tell')
  const [open, setOpen] = useState(null)
  const { data, error, loading, reload } = useData(async () => {
    const [rq, mt, runs] = await Promise.all([
      supabase.from('buyer_requests').select('*').order('created_at', { ascending: false }).limit(500),
      supabase.from('buyer_matches').select('id,request_id,product_id,score,reasons,over_budget,price,status,possible,shown_at_request,emailed_at,created_at,product:products(name,slug,price,images,status)').order('created_at', { ascending: false }).limit(1000),
      supabase.from('automation_runs').select('*').order('ran_at', { ascending: false }).limit(8),
    ])
    for (const x of [rq, mt, runs]) if (x.error) throw new Error(/relation .* does not exist|schema cache/i.test(x.error.message) ? 'Run SQL 44 in Supabase to switch this on.' : x.error.message)
    return { requests: rq.data || [], matches: mt.data || [], runs: runs.data || [] }
  }, [])

  const byId = useMemo(() => Object.fromEntries((data?.requests || []).map((r) => [r.id, r])), [data])
  // a notification's link: open that request (and mark it seen)
  useOpenParam(!!data, (id) => {
    const r = (data?.requests || []).find((x) => x.id === id)
    if (!r) return toast('That request is no longer in the list.', true)
    setOpen(r)
    if (!r.seen_at) supabase.rpc('set_buyer_request', { p_id: r.id, p_seen: true }).then(() => {}, () => {})
  })
  const toTell = useMemo(() => (data?.matches || []).filter((m) => m.status === 'new' && byId[m.request_id]?.status === 'open' && m.product?.status === 'published'), [data, byId])
  const demand = useMemo(() => {
    const g = new Map()
    for (const r of data?.requests || []) {
      if (r.status !== 'open') continue
      const has = (data.matches || []).some((m) => m.request_id === r.id && m.status !== 'dismissed')
      const k = groupKey(r)
      const x = g.get(k) || { key: k, label: r.kind === 'car' ? ([r.make, r.model || (r.make ? '' : r.body)].filter(Boolean).join(' ') || 'Any car') : (r.wants || '').slice(0, 60), kind: r.kind, n: 0, unmet: 0, budgets: [], now: 0 }
      x.n += 1; if (!has) x.unmet += 1; if (r.budget_max) x.budgets.push(Number(r.budget_max)); if (r.timeframe === 'now' || r.timeframe === 'month') x.now += 1
      g.set(k, x)
    }
    return [...g.values()].sort((a, b) => b.unmet - a.unmet || b.n - a.n)
  }, [data])

  if (loading && !data) return <Loading />
  if (error) return <div className="card" role="alert"><strong>Buyer requests could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>

  const openN = data.requests.filter((r) => r.status === 'open').length
  const newN = data.requests.filter((r) => r.status === 'open' && !r.seen_at).length
  const unmet = demand.reduce((s, d) => s + d.unmet, 0)
  const lastRun = data.runs.find((r) => r.job === 'growth_jobs')

  const told = async (m, status) => {
    const { error: e } = await supabase.rpc('set_buyer_match', { p_id: m.id, p_status: status })
    if (e) return toast(e.message, true)
    toast(status === 'sent' ? 'Marked as told. The lead moves to Contacted.' : 'Removed from the list.')
    reload()
  }
  const setReq = async (r, status) => {
    const { error: e } = await supabase.rpc('set_buyer_request', { p_id: r.id, p_status: status, p_seen: true })
    if (e) return toast(e.message, true)
    toast(status === 'open' ? 'Reopened. Checked again against everything live.' : status === 'fulfilled' ? 'Marked as bought.' : 'Closed. No more matches for it.')
    setOpen(null); reload()
  }
  const view = async (r) => {
    setOpen(r)
    if (!r.seen_at) supabase.rpc('set_buyer_request', { p_id: r.id, p_seen: true }).then(() => {}, () => {})
  }

  return (
    <div className="stack wanted">
      <div className="wanted-stats">
        <div><b>{toTell.length}</b><span>matches to tell</span></div>
        <div><b>{openN}</b><span>open requests{newN ? ` · ${newN} new` : ''}</span></div>
        <div><b>{unmet}</b><span>waiting, nothing matches yet</span></div>
      </div>
      <div className="sr-kinds" role="tablist">
        {[['tell', `Tell them${toTell.length ? ` (${toTell.length})` : ''}`], ['demand', 'What people want'], ['all', 'All requests'], ['jobs', 'Automatic jobs']].map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === 'tell' && (toTell.length === 0
        ? <Empty title="No matches waiting">When a car or product is listed that fits someone’s request, it appears here with the WhatsApp message ready. Share <Link to="/find/car">/find/car</Link> and <Link to="/find/product">/find/product</Link> so buyers can ask.</Empty>
        : <div className="wanted-list">{toTell.map((m) => {
          const r = byId[m.request_id]
          return (
            <div key={m.id} className="wanted-card">
              <div className="wanted-top"><b>{r.name || 'Buyer'}</b><span className="small muted">{prettyPhone(r.phone)}{r.timeframe ? ` · ${WHEN[r.timeframe]}` : ''}</span></div>
              <p className="small">Wants: {summary(r)}</p>
              <p><b>{m.product?.name}</b> · {money(m.product?.price)}{m.over_budget ? <span className="wanted-over"> · {money(m.over_budget)} over budget</span> : null}</p>
              <p className="small muted">{(m.reasons || []).join(' · ')}{m.emailed_at ? ' · emailed to them' : ''}</p>
              <div className="fm-actions">
                <a className="btn primary small" href={`https://wa.me/${waNumber(r.phone)}?text=${encodeURIComponent(waText(r, m.product))}`} target="_blank" rel="noreferrer">Open WhatsApp</a>
                <button type="button" className="btn small" onClick={() => told(m, 'sent')}>I told them</button>
                <button type="button" className="btn ghost small" onClick={() => told(m, 'dismissed')}>Not right</button>
              </div>
            </div>
          )
        })}</div>)}

      {tab === 'demand' && (demand.length === 0
        ? <Empty title="No open requests yet">What buyers ask for shows here, grouped, so you know which cars and products to source first.</Empty>
        : (
          <div className="card">
            <p className="small muted">Open requests grouped by what was asked. “Nothing yet” means no live listing matches: that is what to ask your dealers and sellers for.</p>
            <div className="wanted-demand">{demand.map((d) => (
              <div key={d.key} className="wanted-card">
                <div className="wanted-top"><b>{d.kind === 'car' ? '🚗 ' : '🛍️ '}{d.label}</b><span className="small muted">{d.n} asked</span></div>
                <p className="small">{d.unmet ? <b className="wanted-over">{d.unmet} with nothing matching yet</b> : 'All have a match'}{d.now ? ` · ${d.now} buying this month` : ''}{d.budgets.length ? ` · budget ${Math.min(...d.budgets) === Math.max(...d.budgets) ? money(d.budgets[0]) : `${money(Math.min(...d.budgets))} – ${money(Math.max(...d.budgets))}`}` : ''}</p>
              </div>
            ))}</div>
            <table className="table wanted-table"><thead><tr><th>Wanted</th><th>Asked</th><th>Nothing yet</th><th>Buying soon</th><th>Budgets</th></tr></thead>
              <tbody>{demand.map((d) => (
                <tr key={d.key}><td>{d.kind === 'car' ? '🚗 ' : '🛍️ '}{d.label}</td><td>{d.n}</td><td>{d.unmet || '—'}</td><td>{d.now || '—'}</td>
                  <td className="small">{d.budgets.length ? (Math.min(...d.budgets) === Math.max(...d.budgets) ? money(d.budgets[0]) : `${money(Math.min(...d.budgets))} – ${money(Math.max(...d.budgets))}`) : '—'}</td></tr>
              ))}</tbody></table>
          </div>
        ))}

      {tab === 'all' && (data.requests.length === 0
        ? <Empty title="No requests yet">Requests from <Link to="/find/car">Find my car</Link> and <Link to="/find/product">Find my product</Link> appear here. Each one is also a lead.</Empty>
        : <div className="lead-list">{data.requests.map((r) => {
          const n = data.matches.filter((m) => m.request_id === r.id && m.status !== 'dismissed').length
          return (
            <button key={r.id} type="button" className="lead-row" onClick={() => view(r)}>
              <span className="lr-main">
                <span className="lr-name">{r.name || 'Buyer'} {!r.seen_at && r.status === 'open' ? <span className="badge">New</span> : null} <span className="small muted">{STATUS[r.status]}</span></span>
                <span className="lr-interest">{r.kind === 'car' ? '🚗 ' : '🛍️ '}{summary(r)}</span>
              </span>
              <span className="small muted">{n ? `${n} match${n > 1 ? 'es' : ''}` : 'No match yet'}<br />{datetime(r.created_at)}</span>
            </button>
          )
        })}</div>)}

      {tab === 'jobs' && (
        <div className="card stack">
          <p className="small muted">Matching runs on its own the moment a car or product is published, its price drops, or it is back in stock. Every few minutes the server also expires requests older than 90 days and re-checks anything changed today. It runs whether or not anyone is online.</p>
          {lastRun ? <p><b>{lastRun.ok ? 'Working' : 'Last run failed'}</b> · last run {datetime(lastRun.ran_at)}</p> : <p><b>No run recorded yet.</b> It starts within a few minutes of SQL 44 being run.</p>}
          {data.runs.length > 0 && <table className="table"><thead><tr><th>When</th><th>Job</th><th>Result</th></tr></thead><tbody>
            {data.runs.map((x) => <tr key={x.id}><td className="small">{datetime(x.ran_at)}</td><td className="small">{x.job === 'growth_jobs' ? 'Expire and re-check' : 'Match on publish'}</td>
              <td className="small">{x.ok ? `${x.detail?.new_matches ?? 0} new match${x.detail?.new_matches === 1 ? '' : 'es'}, ${x.detail?.expired ?? 0} expired` : `Failed: ${x.detail?.error || ''}`}</td></tr>)}
          </tbody></table>}
        </div>
      )}

      {open && (
        <div className="modal-backdrop" onClick={() => setOpen(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-label="Buyer request" onClick={(e) => e.stopPropagation()}>
            <div className="stack">
              <h3 style={{ margin: 0 }}>{open.name || 'Buyer'} · {STATUS[open.status]}</h3>
              <p className="small muted">{prettyPhone(open.phone)}{open.email ? ` · ${open.email}` : ''} · asked {datetime(open.created_at)}{open.ref ? ` · via affiliate ${open.ref}` : ''}</p>
              <p>{open.kind === 'car' ? '🚗 ' : '🛍️ '}{summary(open)}</p>
              {open.location && <p className="small">Town: {open.location}</p>}
              {open.timeframe && <p className="small">{WHEN[open.timeframe]}</p>}
              {open.note && <p className="small muted">{open.note}</p>}
              <p className="small muted">{open.notify ? 'Happy to hear about matches.' : 'Asked us to stop messages.'}</p>
              <h4 style={{ margin: '6px 0 0' }}>Matches</h4>
              {data.matches.filter((m) => m.request_id === open.id).length === 0 ? <p className="small muted">Nothing live matches yet.</p>
                : data.matches.filter((m) => m.request_id === open.id).map((m) => (
                  <p key={m.id} className="small"><Link to={`/p/${m.product?.slug}`}>{m.product?.name}</Link> · {money(m.price)} · {m.status === 'invalidated' ? 'No longer a match' : m.possible ? 'Possible match, confirm requirements' : m.shown_at_request ? 'shown when they asked' : m.status === 'sent' ? 'told' : m.status === 'dismissed' ? 'not right' : 'to tell'}</p>
                ))}
              <div className="fm-actions">
                <a className="btn small" href={`https://wa.me/${waNumber(open.phone)}`} target="_blank" rel="noreferrer">WhatsApp</a>
                {open.lead_id && <Link className="btn small" to="/admin/marketing/leads">Open in Leads</Link>}
                {open.status === 'open'
                  ? <><button type="button" className="btn small" onClick={() => setReq(open, 'fulfilled')}>They bought</button><button type="button" className="btn ghost small" onClick={() => setReq(open, 'closed')}>Close</button></>
                  : <button type="button" className="btn small" onClick={() => setReq(open, 'open')}>Reopen</button>}
                <button type="button" className="btn ghost small" onClick={() => setOpen(null)}>Done</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
