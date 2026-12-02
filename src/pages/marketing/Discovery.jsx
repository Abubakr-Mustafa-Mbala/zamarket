import { useMemo, useState } from 'react'
import { useOpenParam, focusCard } from '../../lib/useOpenParam'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { money, datetime } from '../../lib/format'
import { OUTCOME, RUN_LABEL, diagLine, followRun, runSummary } from '../../lib/machine'
import { Loading, Empty, useToast } from '../../components/ui'
import { waNumber } from '../../lib/phone'
import { useAuth } from '../../lib/auth'

// Lead discovery: the machine that goes out and finds buyers.
//   Found       what it found: their own words and link, score out of 100 with
//               the reasons, what of ours fits, and the next step. You work it:
//               contacted, replied (then make them a lead), not a buyer.
//   Campaigns   what to look for, where, how often, how much it may spend.
//   Add posts   posts you or affiliates saw (Facebook groups, WhatsApp status):
//               paste one, or import a CSV. Same checks, same scoring.
//   Sources     what it can search, and what is blocked and why.
//   Runs        every run: found, kept, duplicates, rejected and why, cost.
//   Settings    on/off, monthly spend cap, score weights and bands.
// It never messages anyone. A high score is not a qualified lead: that needs a reply.
const PRI = { high: ['High priority', 'disc-high'], promising: ['Promising', 'disc-prom'], qualify: ['Needs qualifying', 'disc-qual'], low: ['Low', 'disc-low'] }
const STATUS = { new: 'New', contacted: 'Contacted', replied: 'Replied', converted: 'Now a lead', not_buyer: 'Not a buyer', no_reply: 'No reply', expired: 'Expired' }
const DROP = { seller: 'sellers', not_buyer: 'not buying', unverified_link: 'links not found by the search', no_words: 'no words of theirs', not_in_post: 'not in the pasted post', bad_link: 'bad links', excluded: 'excluded words', too_old: 'too old', unreadable: 'unreadable', off_target: 'about something else', already_known: 'already known', site_did_not_load: 'site did not load' }
const lines = (s) => String(s || '').split(/\n|,/).map((x) => x.trim()).filter(Boolean)

async function callDiscover(body) {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Please sign in again.')
  let r
  try { r = await fetch('/api/discover', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }) } catch { throw new Error('Could not reach the server. Check your connection.') }
  const out = await r.json().catch(() => null)
  if (!out) throw new Error('Lead discovery is not deployed yet.')
  if (!r.ok) throw new Error(out.error || 'It did not work. Try again.')
  return out
}
const csvRows = (text) => {
  const rows = []; let row = []; let cell = ''; let q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ } else if (ch === '"') q = false; else cell += ch }
    else if (ch === '"') q = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = '' }
    else cell += ch
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  const head = (rows.shift() || []).map((h) => h.trim().toLowerCase())
  return rows.filter((r) => r.some((c) => c.trim())).map((r) => Object.fromEntries(head.map((h, i) => [h, (r[i] || '').trim()])))
}

const BLANK = { name: '', mode: 'b2c', category: 'car', offer: '', location: 'Zambia', keywords: '', intent_phrases: '', exclude: 'spares\nparts\nrental\ncar hire\nvacancy\njob', budget_max: '', every_hours: 6, max_cost_month_usd: 2, min_score: 40, status: 'active' }

export default function Discovery() {
  const { seesMoney } = useAuth()
  const toast = useToast()
  const [tab, setTab] = useState('found')
  const [filter, setFilter] = useState('open')
  const [edit, setEdit] = useState(null)
  const [busy, setBusy] = useState('')
  const [paste, setPaste] = useState({ text: '', url: '', date: '', contact: '' })
  const [convert, setConvert] = useState(null)
  const { data, error, loading, reload } = useData(async () => {
    const [o, c, s, r, st, spent, qs, perf, costs, probe] = await Promise.all([
      supabase.from('buying_opportunities').select('*').order('discovered_at', { ascending: false }).limit(300),
      supabase.from('discovery_campaigns').select('*').order('created_at', { ascending: false }),
      supabase.from('discovery_sources').select('*').order('state'),
      supabase.from('discovery_runs').select('*, campaign:discovery_campaigns(name)').order('started_at', { ascending: false }).limit(40),
      supabase.from('discovery_settings').select('*').maybeSingle(),
      supabase.rpc('discovery_spent', { p_campaign: null }),
      supabase.from('discovery_queries').select('*').order('kept', { ascending: false }).order('runs', { ascending: true }),
      supabase.rpc('discovery_performance'),
      supabase.rpc('machine_costs', { p_days: 30 }),
      supabase.from('automation_runs').select('*').eq('job', 'osm_probe').order('ran_at', { ascending: false }).limit(1).maybeSingle(),
    ])
    for (const x of [o, c, s, r, st]) if (x.error) throw new Error(/relation .* does not exist|schema cache/i.test(x.error.message) ? 'Run SQL 45 in Supabase to switch lead discovery on.' : x.error.message)
    // before SQL 46 there are no phrases or performance yet: the rest still works
    return { opps: o.data || [], camps: c.data || [], sources: s.data || [], runs: r.data || [], settings: st.data || {}, spent: Number(spent.data || 0), queries: qs.error ? null : qs.data || [], perf: perf.error ? null : perf.data, costs: costs.error ? null : costs.data, probe: probe.error ? null : probe.data }
  }, [])
  const [setDraft, setSetDraft] = useState(null)

  // a notification's link: show that buyer, whatever the filter
  useOpenParam(!!data, (id) => { setTab('found'); setFilter('all'); focusCard(`opp-${id}`) })
  const opps = useMemo(() => (data?.opps || []).filter((o) => filter === 'all' ? true : filter === 'open' ? ['new', 'contacted', 'replied'].includes(o.status) : o.priority === filter && o.status === 'new').sort((a, b) => b.score - a.score || new Date(b.discovered_at) - new Date(a.discovered_at)), [data, filter])

  if (loading && !data) return <Loading />
  if (error) return <div className="card" role="alert"><strong>Lead discovery could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>

  const camps = data.camps
  const s = data.settings
  const rpc = async (fn, args, ok) => {
    const { error: e } = await supabase.rpc(fn, args)
    if (e) { toast(e.message, true); return false }
    if (ok) toast(ok)
    reload(); return true
  }
  const runNow = async (c) => {
    setBusy(c.id)
    try {
      const r = await callDiscover({ action: 'run', campaign_id: c.id })
      toast('Started on the server. It usually takes a minute or two; you can leave this page.')
      reload()
      if (r.run) toast(runSummary(await followRun(r.run)))
    } catch (e) { toast(e.message, true) }
    setBusy(''); reload()
  }
  const testOsm = async () => {
    setBusy('probe')
    try {
      await callDiscover({ action: 'osm_probe' })
      toast('Testing from the server (about 20 seconds)…')
      const since = Date.now()
      for (let i = 0; i < 20; i++) {
        await new Promise((res) => setTimeout(res, 4000))
        const { data: row } = await supabase.from('automation_runs').select('ran_at').eq('job', 'osm_probe').order('ran_at', { ascending: false }).limit(1).maybeSingle()
        if (row && new Date(row.ran_at).getTime() > since - 5000) break
      }
      toast('Test finished: see the result under OpenStreetMap.')
    } catch (e) { toast(e.message, true) }
    setBusy(''); reload()
  }
  const importRows = async (source, items) => {
    setBusy('import')
    try {
      const r = await callDiscover({ action: 'import', source, items })
      setPaste({ text: '', url: '', date: '', contact: '' })
      toast('Reading the posts on the server…')
      if (r.run) toast(runSummary(await followRun(r.run)))
      setTab('found')
    } catch (e) { toast(e.message, true) }
    setBusy(''); reload()
  }
  const saveCampaign = async (e) => {
    e.preventDefault()
    const payload = { ...edit, keywords: lines(edit.keywords), intent_phrases: lines(edit.intent_phrases), exclude: lines(edit.exclude), sources: ['web_search'] }
    if (await rpc('save_discovery_campaign', { payload }, 'Campaign saved. It runs on its schedule, or press Run now.')) setEdit(null)
  }
  const openEdit = (c) => setEdit(c ? { ...c, keywords: (c.keywords || []).join('\n'), intent_phrases: (c.intent_phrases || []).join('\n'), exclude: (c.exclude || []).join('\n'), budget_max: c.budget_max || '' } : { ...BLANK })
  const highN = data.opps.filter((o) => o.status === 'new' && o.priority === 'high').length
  const newN = data.opps.filter((o) => o.status === 'new').length

  return (
    <div className="stack disc">
      <div className="wanted-stats">
        <div><b>{newN}</b><span>new finds{highN ? ` · ${highN} high` : ''}</span></div>
        <div><b>{camps.filter((c) => c.status === 'active').length}</b><span>campaigns running</span></div>
        {seesMoney && <div><b>US${data.spent.toFixed(2)}</b><span>spent this month of US${Number(s.monthly_budget_usd || 0).toFixed(2)}</span></div>}
      </div>
      {seesMoney && !s.enabled && <p className="card small" role="status">The machine is switched off. Switch it on in Settings.</p>}
      <div className="sr-kinds" role="tablist">
        {[['found', 'Found'], ['campaigns', 'Campaigns'], ['add', 'Add posts'], ['sources', 'Sources'], ['runs', 'Runs'], ['settings', 'Settings']].filter(([k]) => seesMoney || k !== 'settings').map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
        ))}
      </div>

      {tab === 'found' && (
        <>
          <div className="sr-kinds">{[['open', 'To work'], ['high', 'High'], ['promising', 'Promising'], ['qualify', 'Needs qualifying'], ['all', 'Everything']].map(([k, l]) => (
            <button key={k} type="button" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>))}</div>
          {opps.length === 0
            ? <Empty title={data.opps.length ? 'Nothing here' : 'Nothing found yet'}>{data.opps.length ? 'Try another filter.' : camps.length ? 'Campaigns run on their schedule. Press Run now on a campaign, or paste a post you found.' : 'Create a campaign (what to look for, and where), or paste a post you found.'}</Empty>
            : <div className="wanted-list">{opps.map((o) => (
              <div key={o.id} id={`opp-${o.id}`} className="wanted-card">
                <div className="wanted-top"><span><span className={`disc-pri ${PRI[o.priority][1]}`}>{o.score} · {PRI[o.priority][0]}</span> <span className="small muted">{STATUS[o.status]}</span></span>
                  <span className="small muted">{o.source === 'web_search' ? 'Web search' : o.source === 'csv' ? 'CSV' : 'Pasted'} · {o.posted_on ? `posted ${o.posted_on}` : 'date unknown'}</span></div>
                <blockquote className="disc-quote">“{o.evidence}”</blockquote>
                <p className="small">{[o.wants, o.budget ? `budget ${money(o.budget)}` : 'budget unknown', o.location || 'place unknown', o.contact ? `contact in post: ${o.contact}` : null].filter(Boolean).join(' · ')}
                  {o.verification === 'quote_found' ? <span className="muted"> · their words checked on the page</span> : o.verification === 'unverified' ? <span className="muted"> · page not checked: open the link</span> : null}</p>
                {(o.matches || []).length > 0 && <p className="small">Fits: {(o.matches || []).map((m) => `${m.name} (${money(m.price)}${m.over ? `, ${money(m.over)} over` : ''})`).join(' · ')}</p>}
                <p className="small"><b>Next:</b> {o.action}</p>
                {o.reach && <p className="small"><b>How to reach them:</b> {o.reach}</p>}
                {o.draft && <details className="small" open={o.status === 'new'}><summary>Reply, written for them (check it before sending)</summary><p className="disc-draft">{o.draft}</p>
                  <div className="fm-actions"><button type="button" className="btn small" onClick={() => navigator.clipboard?.writeText(o.draft).then(() => toast('Copied. Paste it as your reply.'), () => toast('Copy did not work: select the text instead.', true))}>Copy reply</button>
                    {/^[+0-9 ()-]{9,}$/.test(String(o.contact || '').trim()) && <a className="btn small" href={`https://wa.me/${waNumber(o.contact)}?text=${encodeURIComponent(o.draft)}`} target="_blank" rel="noreferrer">Open WhatsApp</a>}</div></details>}
                {o.status === 'contacted' && o.follow_up_on && <p className="small">Follow up {o.follow_up_on <= new Date().toISOString().slice(0, 10) ? <b>today</b> : `on ${o.follow_up_on}`}.</p>}
                <details className="small"><summary>Why {o.score}?</summary><ul className="disc-why">{(o.breakdown || []).map((b) => <li key={b.part}>{b.part}: {b.points}/{b.of} · {b.why}</li>)}</ul></details>
                <div className="fm-actions">
                  {/^https?:/.test(o.source_url) && <a className="btn small" href={o.source_url} target="_blank" rel="noreferrer noopener">Open their post</a>}
                  {o.status === 'new' && <button type="button" className="btn small" onClick={() => rpc('set_opportunity', { p_id: o.id, p_status: 'contacted' }, 'Marked as contacted.')}>I contacted them</button>}
                  {['new', 'contacted', 'replied'].includes(o.status) && <button type="button" className="btn primary small" onClick={() => setConvert({ o, name: '', phone: o.contact || '' })}>They replied: make a lead</button>}
                  {o.status === 'contacted' && <button type="button" className="btn small" onClick={() => rpc('set_opportunity', { p_id: o.id, p_status: 'followed_up' }, 'Followed up. Next reminder in 4 days.')}>I followed up</button>}
                  {o.status === 'contacted' && <button type="button" className="btn ghost small" onClick={() => rpc('set_opportunity', { p_id: o.id, p_status: 'no_reply' }, 'Marked: no reply.')}>No reply</button>}
                  {['new', 'contacted'].includes(o.status) && <button type="button" className="btn ghost small" onClick={() => rpc('set_opportunity', { p_id: o.id, p_status: 'not_buyer' }, 'Removed.')}>Not a buyer</button>}
                </div>
              </div>))}</div>}
        </>
      )}

      {tab === 'campaigns' && (
        <div className="stack">
          <button type="button" className="btn primary" onClick={() => openEdit(null)}>New campaign</button>
          {camps.length === 0 ? <Empty title="No campaigns yet">A campaign says what to look for (for example “Toyota Fortuner buyers in Zambia”), the words buyers use, words to skip, how often and how much it may spend.</Empty>
            : camps.map((c) => (
              <div key={c.id} className="wanted-card">
                <div className="wanted-top"><b>{c.name}</b><span className="small muted">{c.status === 'active' ? `next run ${datetime(c.next_run_at)}` : 'Paused'}</span></div>
                <p className="small">{c.mode === 'b2b' ? 'Businesses' : 'People'} · {c.category} · {c.location} · every {c.every_hours} h{seesMoney ? ` · up to US$${Number(c.max_cost_month_usd).toFixed(2)}/month` : ''} · min score {c.min_score}</p>
                {data.queries ? <Phrases c={c} qs={data.queries.filter((q) => q.campaign_id === c.id)} rpc={rpc} />
                  : <p className="small muted">Phrases: {(c.intent_phrases.length ? c.intent_phrases : c.keywords).join(' · ')}</p>}
                {c.fail_count > 0 && <p className="small" role="status">Last {c.fail_count} run{c.fail_count > 1 ? 's' : ''} failed: it waits longer before trying again. See Runs.</p>}
                <div className="fm-actions">
                  <button type="button" className="btn small primary" disabled={!!busy} onClick={() => runNow(c)}>{busy === c.id ? 'Searching… (up to 30 s)' : 'Run now'}</button>
                  <button type="button" className="btn small" onClick={() => openEdit(c)}>Edit</button>
                  <button type="button" className="btn ghost small" onClick={() => rpc('set_discovery_campaign', { p_id: c.id, p_status: c.status === 'active' ? 'paused' : 'active' }, c.status === 'active' ? 'Paused.' : 'Running again.')}>{c.status === 'active' ? 'Pause' : 'Resume'}</button>
                  <button type="button" className="btn ghost small" onClick={() => { if (window.confirm(`Delete “${c.name}”? What it found stays.`)) rpc('set_discovery_campaign', { p_id: c.id, p_status: 'delete' }, 'Deleted.') }}>Delete</button>
                </div>
              </div>))}
        </div>
      )}

      {tab === 'add' && (
        <div className="stack">
          <form className="card stack sr-form" onSubmit={(e) => { e.preventDefault(); importRows('paste', [paste]) }}>
            <h3 style={{ margin: 0 }}>Paste a post you found</h3>
            <p className="small muted">From a Facebook group, Marketplace, a WhatsApp status, a forum. The machine checks it is someone buying, keeps their own words, scores it and finds what of ours fits.</p>
            <label><span>Their post (copy the words)</span><textarea className="input" rows={4} required maxLength={2000} value={paste.text} onChange={(e) => setPaste({ ...paste, text: e.target.value })} placeholder="e.g. Looking for a Toyota Fortuner 2015+, budget 450k, Lusaka. Inbox me" /></label>
            <div className="sr-two">
              <label><span>Link to the post (Share → Copy link)</span><input className="input" type="url" value={paste.url} onChange={(e) => setPaste({ ...paste, url: e.target.value })} placeholder="https://…" /></label>
              <label><span>Date posted</span><input className="input" type="date" value={paste.date} onChange={(e) => setPaste({ ...paste, date: e.target.value })} /></label>
            </div>
            <label><span>Number or email they made public (optional)</span><input className="input" value={paste.contact} onChange={(e) => setPaste({ ...paste, contact: e.target.value })} /></label>
            <button className="btn primary" disabled={busy === 'import'}>{busy === 'import' ? 'Reading…' : 'Check and save'}</button>
          </form>
          <div className="card stack">
            <h3 style={{ margin: 0 }}>Import a CSV</h3>
            <p className="small muted">Columns: <code>url, text, date, contact</code> (date as 2026-12-01). Up to 20 rows at a time.</p>
            <input type="file" accept=".csv,text/csv" disabled={busy === 'import'} onChange={async (e) => {
              const f = e.target.files?.[0]; if (!f) return
              const rows = csvRows(await f.text()); e.target.value = ''
              if (!rows.length || !('text' in rows[0])) return toast('The CSV needs a "text" column (and url, date, contact).', true)
              if (rows.length > 20) toast(`Importing the first 20 of ${rows.length} rows. Import the rest next.`)
              importRows('csv', rows.slice(0, 20))
            }} />
          </div>
        </div>
      )}

      {tab === 'sources' && (
        <div className="wanted-list">{data.sources.map((x) => (
          <div key={x.key} className="wanted-card">
            <div className="wanted-top"><b>{x.name}</b><span className="small muted">{x.state === 'ready' ? (x.enabled ? (x.paused_until && new Date(x.paused_until) > new Date() ? 'Paused' : 'On') : 'Off') : x.state === 'blocked' ? 'Not possible' : 'Needs setting up'}</span></div>
            {x.paused_until && new Date(x.paused_until) > new Date() && (
              <p className="small" role="status">Paused until {datetime(x.paused_until)}: {x.pause_reason || 'the provider was unavailable'}. Nothing is attempted (or spent) meanwhile.{' '}
                <button type="button" className="btn ghost small" onClick={() => rpc('source_resume', { p_key: x.key }, 'Resumed.')}>Resume now</button></p>
            )}
            <p className="small">{x.notes}</p>
            {x.cost_note && <p className="small muted">Cost: {x.cost_note}</p>}
            {x.last_error && <p className="small muted">Last problem {datetime(x.last_error_at)}: {x.last_error}</p>}
            {x.last_ok_at && <p className="small muted">Last worked {datetime(x.last_ok_at)}</p>}
            {x.state === 'ready' && <div className="fm-actions"><button type="button" className="btn small" onClick={() => rpc('set_discovery_source', { p_key: x.key, p_enabled: !x.enabled }, x.enabled ? 'Switched off.' : 'Switched on.')}>{x.enabled ? 'Switch off' : 'Switch on'}</button>
              {x.key === 'osm' && <button type="button" className="btn small" disabled={busy === 'probe'} onClick={testOsm}>{busy === 'probe' ? 'Testing…' : 'Test the connection'}</button>}</div>}
            {x.key === 'osm' && data.probe && <OsmProbe p={data.probe} />}
          </div>))}</div>
      )}

      {tab === 'runs' && seesMoney && data.costs && <Costs costs={data.costs} />}
      {tab === 'runs' && seesMoney && data.perf && <Performance perf={data.perf} />}
      {tab === 'runs' && (data.runs.length === 0
        ? <Empty title="No runs yet">Each search and import is recorded here with what it found and what it cost.</Empty>
        : <div className="wanted-list">{data.runs.map((r) => (
          <div key={r.id} className="wanted-card">
            <div className="wanted-top"><b>{r.campaign?.name || RUN_LABEL[r.source] || r.source}</b><span className="small muted">{datetime(r.started_at)} · {r.trigger === 'schedule' ? 'automatic' : r.trigger}</span></div>
            <p className="small">{r.status === 'running' ? 'Running on the server…' : r.status === 'skipped' ? `Skipped: ${r.error}` : r.status === 'failed' ? `Failed: ${r.error || 'unknown error'}` : r.outcome && r.outcome !== 'ok' ? OUTCOME[r.outcome] || r.outcome : r.found === 0 ? 'Searched fine: nothing came back' : `Kept ${r.saved} · ${r.duplicates} already known · ${r.rejected} dropped${r.below ? ` · ${r.below} below minimum` : ''}`}{r.query ? ` · searched “${r.query}”` : ''}</p>
            {diagLine(r.diag) && <p className="small muted">{diagLine(r.diag)}</p>}
            {r.rejected_why && Object.keys(r.rejected_why).length > 0 && <p className="small muted">Dropped: {Object.entries(r.rejected_why).map(([k, n]) => `${n} ${DROP[k] || k}`).join(', ')}</p>}
            {r.diag?.why && Object.keys(r.diag.why).length > 0 && !r.rejected_why && <p className="small muted">Dropped: {Object.entries(r.diag.why).map(([k, n]) => `${n} ${DROP[k] || k}`).join(', ')}</p>}
            {r.diag?.campaign_rests && <p className="small" role="status">{r.diag.campaign_rests}</p>}
            {seesMoney && <p className="small muted">{r.status === 'running' ? `Reserved US$${Number(r.reserved_usd ?? r.cost_usd ?? 0).toFixed(4)}` : `Cost about US$${Number(r.cost_usd || 0).toFixed(4)}${r.cost_basis === 'reserved' ? ' (no usage figures came back, so the reserved amount is counted: it may have been billed)' : r.cost_basis === 'free' ? ' (free source)' : r.reserved_usd != null && Number(r.reserved_usd) !== Number(r.cost_usd) ? ` (reserved US$${Number(r.reserved_usd).toFixed(4)} before it ran${r.diag?.overran_reservation_by ? `; over by US$${Number(r.diag.overran_reservation_by).toFixed(4)}` : ''})` : ''}`}</p>}
          </div>))}</div>)}

      {tab === 'settings' && (() => {
        const d = setDraft || { enabled: s.enabled, monthly_budget_usd: s.monthly_budget_usd, max_age_days: s.max_age_days, weights: { ...(s.weights || {}) }, bands: { ...(s.bands || {}) } }
        const sum = Object.values(d.weights || {}).reduce((a, b) => a + Number(b || 0), 0)
        return (
          <form className="card stack sr-form" onSubmit={async (e) => { e.preventDefault(); if (await rpc('save_discovery_settings', { payload: d }, 'Settings saved.')) setSetDraft(null) }}>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}><input type="checkbox" checked={!!d.enabled} onChange={(e) => setSetDraft({ ...d, enabled: e.target.checked })} /> The machine is on</label>
            <div className="sr-two">
              <label><span>Monthly spending limit (US$)</span><input className="input" type="number" min="0" max="500" step="0.5" value={d.monthly_budget_usd} onChange={(e) => setSetDraft({ ...d, monthly_budget_usd: e.target.value })} /></label>
              <label><span>Ignore posts older than (days)</span><input className="input" type="number" min="3" max="365" value={d.max_age_days} onChange={(e) => setSetDraft({ ...d, max_age_days: e.target.value })} /></label>
            </div>
            <p className="small muted">When the limit is reached, runs stop until next month. Each search reserves US${Number(s.reserve_usd ?? 0.06).toFixed(2)} before it starts, so runs at the same time can't pass the limit; the real cost replaces it when it finishes. Costs are estimates from what OpenAI reports.</p>
            {s.retire_after != null && <label><span>Rest a phrase for 30 days after this many searches in a row with no buyer</span><input className="input" type="number" min="2" max="50" value={d.retire_after ?? s.retire_after} onChange={(e) => setSetDraft({ ...d, retire_after: e.target.value })} /></label>}
            <h4 style={{ margin: 0 }}>Score weights (must add up to 100; now {sum})</h4>
            <div className="disc-weights">{[['intent', 'Buying intent'], ['product', 'Product fit'], ['budget', 'Budget'], ['location', 'Location'], ['urgency', 'Urgency'], ['recency', 'Recency']].map(([k, l]) => (
              <label key={k}><span>{l}</span><input className="input" type="number" min="0" max="100" value={d.weights?.[k] ?? 0} onChange={(e) => setSetDraft({ ...d, weights: { ...d.weights, [k]: Number(e.target.value) } })} /></label>))}</div>
            <h4 style={{ margin: 0 }}>Bands</h4>
            <div className="disc-weights">{[['high', 'High from'], ['promising', 'Promising from'], ['qualify', 'Needs qualifying from']].map(([k, l]) => (
              <label key={k}><span>{l}</span><input className="input" type="number" min="1" max="100" value={d.bands?.[k] ?? 0} onChange={(e) => setSetDraft({ ...d, bands: { ...d.bands, [k]: Number(e.target.value) } })} /></label>))}</div>
            <button className="btn primary" disabled={sum !== 100}>Save settings</button>
          </form>
        )
      })()}

      {edit && (
        <div className="modal-backdrop" onClick={() => setEdit(null)}>
          <form className="modal stack sr-form" role="dialog" aria-modal="true" aria-label="Discovery campaign" onClick={(e) => e.stopPropagation()} onSubmit={saveCampaign}>
            <h3 style={{ margin: 0 }}>{edit.id ? 'Edit campaign' : 'New campaign'}</h3>
            <label><span>Name</span><input className="input" required maxLength={80} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Toyota Fortuner buyers" /></label>
            <div className="sr-two">
              <label><span>Looking for</span><select className="input" value={edit.mode} onChange={(e) => setEdit({ ...edit, mode: e.target.value })}><option value="b2c">People buying</option><option value="b2b">Businesses buying</option></select></label>
              <label><span>What</span><select className="input" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}><option value="car">Cars</option><option value="product">Products</option><option value="lunch">Lunch / catering</option><option value="service">Services</option></select></label>
            </div>
            <div className="sr-two">
              <label><span>Where</span><input className="input" maxLength={60} value={edit.location} onChange={(e) => setEdit({ ...edit, location: e.target.value })} /></label>
              <label><span>Their budget, up to (K, optional)</span><input className="input" inputMode="numeric" value={edit.budget_max} onChange={(e) => setEdit({ ...edit, budget_max: e.target.value.replace(/[^0-9]/g, '') })} /></label>
            </div>
            <label><span>What we offer (one line)</span><input className="input" maxLength={200} value={edit.offer || ''} onChange={(e) => setEdit({ ...edit, offer: e.target.value })} placeholder="Trusted used SUVs in Lusaka, viewing before you pay" /></label>
            <label><span>What buyers write (one per line; searched in turn)</span><textarea className="input" rows={3} value={edit.intent_phrases} onChange={(e) => setEdit({ ...edit, intent_phrases: e.target.value })} placeholder={'looking for a Toyota Fortuner\nFortuner wanted\nwho has a 7 seater SUV'} /></label>
            <label><span>Product words (one per line)</span><textarea className="input" rows={2} value={edit.keywords} onChange={(e) => setEdit({ ...edit, keywords: e.target.value })} placeholder={'Fortuner\nSUV\n7 seater'} /></label>
            <label><span>Skip posts with these words (one per line)</span><textarea className="input" rows={3} value={edit.exclude} onChange={(e) => setEdit({ ...edit, exclude: e.target.value })} /></label>
            <div className="disc-weights">
              <label><span>Every (hours)</span><input className="input" type="number" min="1" max="168" value={edit.every_hours} onChange={(e) => setEdit({ ...edit, every_hours: e.target.value })} /></label>
              {seesMoney && <label><span>Max US$/month</span><input className="input" type="number" min="0" max="100" step="0.5" value={edit.max_cost_month_usd} onChange={(e) => setEdit({ ...edit, max_cost_month_usd: e.target.value })} /></label>}
              <label><span>Keep from score</span><input className="input" type="number" min="0" max="100" value={edit.min_score} onChange={(e) => setEdit({ ...edit, min_score: e.target.value })} /></label>
            </div>
            <div className="fm-actions"><button className="btn primary">Save</button><button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></div>
          </form>
        </div>
      )}

      {convert && (
        <div className="modal-backdrop" onClick={() => setConvert(null)}>
          <form className="modal stack sr-form" role="dialog" aria-modal="true" aria-label="Make a lead" onClick={(e) => e.stopPropagation()} onSubmit={async (e) => { e.preventDefault(); if (await rpc('convert_opportunity', { p_id: convert.o.id, p_name: convert.name, p_phone: convert.phone }, 'Now a lead and a buyer request. New listings that fit will be matched to them.')) setConvert(null) }}>
            <h3 style={{ margin: 0 }}>They replied: make them a lead</h3>
            <p className="small muted">Only once they have replied and given you their number. They become a lead (Leads) and a buyer request (matched automatically to new listings).</p>
            <label><span>Their name</span><input className="input" required maxLength={80} value={convert.name} onChange={(e) => setConvert({ ...convert, name: e.target.value })} /></label>
            <label><span>Their WhatsApp number</span><input className="input" required inputMode="tel" value={convert.phone} onChange={(e) => setConvert({ ...convert, phone: e.target.value })} /></label>
            <div className="fm-actions"><button className="btn primary">Make a lead</button><button type="button" className="btn ghost" onClick={() => setConvert(null)}>Cancel</button></div>
          </form>
        </div>
      )}
    </div>
  )
}

// The search phrases of one campaign, and how each has done.
function Phrases({ c, qs, rpc }) {
  const [more, setMore] = useState(false)
  const [add, setAdd] = useState('')
  const active = qs.filter((q) => q.status === 'active')
  const retired = qs.filter((q) => q.status !== 'active')
  const best = qs.filter((q) => q.kept > 0).sort((a, b) => b.kept / b.runs - a.kept / a.runs)[0]
  return (
    <div className="small">
      <p className="muted">{active.length} phrases in use{retired.length ? `, ${retired.length} resting after finding nobody (tried again later)` : ''}.{best ? ` Best so far: “${best.query}” (${best.kept} buyer${best.kept > 1 ? 's' : ''} in ${best.runs} search${best.runs > 1 ? 'es' : ''}).` : ''}</p>
      <button type="button" className="fm-more" onClick={() => setMore(!more)}>{more ? 'Hide phrases' : 'See phrases and results'}</button>
      {more && (
        <div className="stack" style={{ marginTop: 8 }}>
          <div className="disc-scroll"><table className="table"><thead><tr><th>Phrase</th><th>Searches</th><th>Buyers</th><th /></tr></thead><tbody>
            {qs.map((q) => (
              <tr key={q.id} className={q.status !== 'active' ? 'muted' : ''}><td>{q.query}{q.origin === 'yours' ? ' · yours' : ''}{q.status !== 'active' && q.paused_until ? ` · resting until ${q.paused_until.slice(0, 10)}` : ''}</td><td>{q.runs}</td><td>{q.kept}</td>
                <td><button type="button" className="btn ghost small" onClick={() => rpc('set_discovery_query', { p_campaign: c.id, p_query: q.query, p_status: q.status === 'active' ? 'paused' : 'active' }, q.status === 'active' ? 'Resting for 30 days.' : 'Back in use.')}>{q.status === 'active' ? 'Rest' : 'Use now'}</button></td></tr>
            ))}
          </tbody></table></div>
          <form className="fm-actions" onSubmit={async (e) => { e.preventDefault(); if (await rpc('set_discovery_query', { p_campaign: c.id, p_query: add, p_status: 'add' }, 'Phrase added. It is searched next.')) setAdd('') }}>
            <input className="input" style={{ flex: 1, minWidth: 180 }} value={add} onChange={(e) => setAdd(e.target.value)} placeholder="Another way buyers write it" />
            <button className="btn small">Add</button>
            <button type="button" className="btn ghost small" onClick={() => rpc('set_discovery_query', { p_campaign: c.id, p_query: '', p_status: 'regenerate' }, 'Phrases written again from the campaign and live stock.')}>Write more phrases</button>
          </form>
        </div>
      )}
    </div>
  )
}

// What each Overpass server said to our server, in its own words.
function OsmProbe({ p }) {
  const d = p.detail || {}
  return (
    <details className="small" open>
      <summary>Connection test, {datetime(p.ran_at)}</summary>
      {(d.status || []).map((x) => (
        <p key={x.url} className="small" style={{ margin: '6px 0' }}><b>{new URL(x.url).hostname}</b>: {x.status} in {(x.ms / 1000).toFixed(1)} s
          {x.seen_as ? ` · sees us as ${x.seen_as}` : ''}{x.rate_limit != null ? ` · rate limit ${x.rate_limit}` : ''}{x.slots != null ? ` · ${x.slots} free slots` : ''}
          {x.error ? ` · ${x.error}` : ''}<br /><span className="muted">{(x.body || '').slice(0, 300)}</span></p>))}
      {d.query
        ? <p className="small">Tiny query on the main server: {d.query.status} in {(d.query.ms / 1000).toFixed(1)} s<br /><span className="muted">{(d.query.body || '').slice(0, 300)}</span></p>
        : <p className="small muted">{d.note}</p>}
      <p className="tiny muted">Identified as: {d.user_agent}</p>
    </details>
  )
}

// Every engine's spending in the last 30 days: what was wasted and what each useful result cost.
const ENGINE_NAME = { discovery: 'Lead discovery', abm: 'ABM', backlink: 'Backlinks', other: 'Other' }
function Costs({ costs }) {
  const per = (cost, n) => (n > 0 ? `US$${(cost / n).toFixed(3)}` : '—')
  const usd = (n) => `US$${Number(n || 0).toFixed(3)}`
  return (
    <div className="card stack">
      <h3 style={{ margin: 0 }}>Spending, last 30 days</h3>
      <div className="disc-scroll"><table className="table"><thead><tr><th>Engine</th><th>Runs</th><th>Spent</th><th>On failed runs</th><th>On empty runs</th><th>Not confirmed</th><th>Useful results</th><th>Per useful result</th></tr></thead><tbody>
        {(costs.engines || []).map((e) => <tr key={e.engine}><td>{ENGINE_NAME[e.engine] || e.engine}</td><td>{e.runs}</td><td>{usd(e.spent)}</td><td>{usd(e.failed_spend)} ({e.failed_runs})</td><td>{usd(e.empty_spend)} ({e.empty_runs})</td><td>{usd(e.unconfirmed_spend)}</td><td>{e.useful} {e.useful_label}</td><td>{per(Number(e.spent), e.useful)}</td></tr>)}
      </tbody></table></div>
      <p className="tiny muted">Costs are estimates from OpenAI's usage figures and the prices set on Netlify; your OpenAI usage page is the true bill. “Not confirmed” is money counted from the reservation because no usage figures came back (a timeout): it may or may not have been billed.</p>
    </div>
  )
}

// What finding buyers costs, per source and per campaign.
function Performance({ perf }) {
  const per = (cost, n) => (n > 0 ? `US$${(cost / n).toFixed(2)}` : '—')
  return (
    <div className="card stack">
      <h3 style={{ margin: 0 }}>What it costs to find buyers</h3>
      <p className="small muted">All time. A valid find is a buyer the machine kept and you did not mark “not a buyer”. A lead is one who replied and became a lead.</p>
      <div className="disc-scroll"><table className="table"><thead><tr><th>Campaign</th><th>Spent</th><th>Valid finds</th><th>Per find</th><th>Leads</th><th>Per lead</th></tr></thead><tbody>
        {(perf.by_campaign || []).map((c) => <tr key={c.id}><td>{c.name}</td><td>US${Number(c.cost).toFixed(2)}</td><td>{c.valid}</td><td>{per(Number(c.cost), c.valid)}</td><td>{c.leads}</td><td>{per(Number(c.cost), c.leads)}</td></tr>)}
      </tbody></table></div>
      <div className="disc-scroll"><table className="table"><thead><tr><th>Source</th><th>Searches</th><th>Came back empty</th><th>Failed</th><th>Kept</th><th>Leads</th></tr></thead><tbody>
        {(perf.by_source || []).map((x) => <tr key={x.source}><td>{RUN_LABEL[x.source] || x.source}</td><td>{x.runs}</td><td>{x.empty_runs}</td><td>{x.failed}</td><td>{x.kept}</td><td>{x.leads}</td></tr>)}
      </tbody></table></div>
    </div>
  )
}
