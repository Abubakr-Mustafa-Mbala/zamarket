import { useEffect, useMemo, useRef, useState } from 'react'
import { useOpenParam } from '../../lib/useOpenParam'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { useData } from '../../lib/useData'
import { datetime } from '../../lib/format'
import { Loading, Empty, useToast } from '../../components/ui'
import { waNumber } from '../../lib/phone'
import { followRun, OUTCOME, importRow } from '../../lib/machine'
import GIcon from '../../components/GrowthIcons'
import '../../abm.css'

// ABM: business accounts worth winning, found and researched by the server.
//   Accounts   each business: score and tier with the reasons, facts with
//              their links, what is still unverified, who to ask for, the
//              questions to ask, and a first message to approve.
//   Profiles   who you are looking for (offer, area, kinds of business, needs
//              to check, decision-makers, what rules them out, schedule).
//   Add        a business you know, or a CSV of them.
// Businesses come from OpenStreetMap and from the web (same web search and
// monthly limit as lead discovery). Decision-makers are named only when a
// public page names them in the role, with the link kept.
// Nothing goes out without your approval. A reply makes them an office lead
// in Customer Finder. Map data © OpenStreetMap contributors.
const STAGE = {
  discovered: 'Found', researched: 'Researched', approved: 'Approved', channel_verified: 'Contact checked', message_ready: 'Message ready',
  outreach_approved: 'Approved to send', sent: 'Sent', follow_up: 'Followed up', replied: 'Replied', meeting: 'Meeting', proposal: 'Proposal sent', won: 'Won', lost: 'Lost', disqualified: 'Not a fit',
}
const OPEN = ['discovered', 'researched', 'approved', 'channel_verified', 'message_ready', 'outreach_approved', 'sent', 'follow_up', 'replied', 'meeting', 'proposal']
const lines = (s) => String(s || '').split('\n').map((x) => x.trim()).filter(Boolean)
const today = () => new Date().toISOString().slice(0, 10)
const isTodo = (a) => a.stage === 'message_ready' || ((a.stage === 'sent' || a.stage === 'follow_up') && a.follow_up_on && a.follow_up_on <= today())
const shortDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const stageGroup = (s) => ({ discovered: 'new', researched: 'new', approved: 'new', channel_verified: 'new', message_ready: 'ready', outreach_approved: 'ready', sent: 'sent', follow_up: 'sent', replied: 'talk', meeting: 'talk', proposal: 'talk', won: 'won' }[s] || 'closed')
// The road an account travels, as six steps the eye can follow.
const ROAD = [['Found', ['discovered']], ['Researched', ['researched', 'approved', 'channel_verified']], ['Message ready', ['message_ready', 'outreach_approved']], ['Sent', ['sent', 'follow_up']], ['Talking', ['replied', 'meeting', 'proposal']], ['Won', ['won']]]
const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('')

// A score out of 100 as a ring, coloured by tier.
function ScoreRing({ score = 0, tier = 3, size = 56 }) {
  const r = 15.5; const c = 2 * Math.PI * r
  return (
    <span className={`abm-ring t${tier}`} style={{ width: size, height: size }} role="img" aria-label={`Score ${score} of 100, Tier ${tier}`}>
      <svg viewBox="0 0 36 36" aria-hidden><circle cx="18" cy="18" r={r} className="bg" /><circle cx="18" cy="18" r={r} className="fg" strokeDasharray={`${(Math.max(0, Math.min(100, score)) / 100) * c} ${c}`} /></svg>
      <b>{score}</b>
    </span>
  )
}

async function callDiscover(body) {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Please sign in again.')
  let r
  try { r = await fetch('/api/discover', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) }) } catch { throw new Error('Could not reach the server. Check your connection.') }
  const out = await r.json().catch(() => null)
  if (!out) throw new Error('ABM is not deployed yet.')
  if (!r.ok) throw new Error(out.error || 'It did not work. Try again.')
  return out
}
const csvRows = (text) => {
  const rows = text.split(/\r?\n/).filter((l) => l.trim()).map((l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '').replace(/""/g, '"').trim()))
  const head = (rows.shift() || []).map((h) => h.toLowerCase())
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] || ''])))
}

export default function Abm() {
  const { seesMoney, isMarketer, role } = useAuth()
  const canAssign = role === 'founder' || role === 'ops'
  const toast = useToast()
  const [tab, setTab] = useState('accounts')
  const [filter, setFilter] = useState('todo')
  const [open, setOpen] = useState(null)
  const [edit, setEdit] = useState(null)
  const [mail, setMail] = useState(null)
  const [busy, setBusy] = useState('')
  const [add, setAdd] = useState({ name: '', website: '', phone: '', email: '', area: 'Lusaka', industry: '' })
  const { data, error, loading, reload } = useData(async () => {
    const [a, p, acts, people, map, campaigns, team, sent, pool] = await Promise.all([
      supabase.from('business_accounts').select('*').order('score', { ascending: false }).limit(500),
      supabase.rpc('mk_abm_profiles'),
      supabase.from('account_activities').select('*').order('created_at', { ascending: false }).limit(300),
      supabase.from('account_contacts').select('*').order('created_at'),
      supabase.rpc('osm_extract_status'),
      supabase.from('campaigns').select('id,name').eq('status', 'active').eq('goal', 'customers').order('name'),
      canAssign ? supabase.from('profiles').select('id,full_name').in('role', ['founder', 'ops', 'marketing']).order('full_name') : { data: [] },
      supabase.rpc('mk_outreach_emails', { p_days: 60 }),
      supabase.rpc('mk_email_pool'),
    ])
    for (const x of [a, p, acts, campaigns, team]) if (x.error) throw new Error(/relation .* does not exist|schema cache/i.test(x.error.message) ? 'The acquisition database update is missing. Ask your administrator to apply SQL 57.' : x.error.message)
    return { team: team.data || [], campaigns: campaigns.data || [], accounts: a.data || [], profiles: p.data || [], acts: acts.data || [], people: people.error ? [] : people.data || [], map: map.error ? null : map.data, sent: sent.error ? null : (Array.isArray(sent.data) ? sent.data : []), pool: pool.error ? null : pool.data }
  }, [canAssign])
  // a notification's link: open that business
  useOpenParam(!!data, (id) => { setTab('accounts'); setOpen(id) })

  const list = useMemo(() => (data?.accounts || []).filter((a) => {
    if (filter === 'todo') return isTodo(a)
    if (filter === 'tier1') return a.tier === 1 && OPEN.includes(a.stage)
    if (filter === 'working') return ['outreach_approved', 'sent', 'follow_up', 'replied', 'meeting', 'proposal'].includes(a.stage)
    if (filter === 'closed') return ['won', 'lost', 'disqualified'].includes(a.stage)
    return true
  }), [data, filter])

  if (loading && !data) return <Loading />
  if (error) return <div className="card" role="alert"><strong>ABM could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>

  const rpc = async (fn, args, ok) => {
    const { error: e } = await supabase.rpc(fn, args)
    if (e) { toast(e.message, true); return false }
    if (ok) toast(ok)
    reload(); return true
  }
  const step = async (p, s) => {
    setBusy(p.id + s)
    try {
      const r = await callDiscover({ action: 'abm', profile_id: p.id, step: s })
      toast('Started on the server. It can take a minute or two; you can leave this page.')
      reload()
      const run = r.run ? await followRun(r.run) : null
      toast(!run ? 'Still running on the server. The result will appear here and in Lead discovery → Runs.'
        : run.status === 'failed' ? `Failed: ${run.error || OUTCOME[run.outcome] || 'unknown error'}`
          : s === 'abm_people' ? `${run.saved || 0} decision-maker${run.saved === 1 ? '' : 's'} named (only when a public page names them).`
            : `${OUTCOME[run.outcome] || 'Done'}: ${run.saved || 0} saved, ${run.duplicates || 0} already known.`)
    } catch (e) { toast(e.message, true) }
    setBusy(''); reload()
  }
  const acc = open ? data.accounts.find((a) => a.id === open) : null
  const autoToday = data.acts.filter((x) => x.kind === 'emailed' && String(x.detail || '').startsWith('Automatic') && String(x.created_at).slice(0, 10) === today()).length
  const counts = { found: data.accounts.length, t1: data.accounts.filter((a) => a.tier === 1).length, working: data.accounts.filter((a) => ['sent', 'follow_up', 'replied', 'meeting', 'proposal'].includes(a.stage)).length, won: data.accounts.filter((a) => a.stage === 'won').length, todo: data.accounts.filter(isTodo).length }

  return (
    <div className="stack disc">
      <div className="abm-kpis">
        <div><span>Businesses found</span><b>{counts.found}</b><small>{counts.t1} in Tier 1</small></div>
        <div className={counts.todo ? 'hot' : ''}><span>To do today</span><b>{counts.todo}</b><small>{counts.todo ? 'messages and follow-ups' : 'all clear'}</small></div>
        <div><span>In conversation</span><b>{counts.working}</b><small>sent, replied or meeting</small></div>
        <div><span>Won</span><b>{counts.won}</b><small>offices now customers</small></div>
      </div>
      <div className="sr-kinds" role="tablist">
        {[['accounts', 'Accounts'], ['emails', 'Emails sent'], ['profiles', 'Profiles'], ['add', 'Add a business']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'accounts' && (
        <>
          <div className="sr-kinds">{[['todo', 'To do today'], ['tier1', 'Tier 1'], ['working', 'In progress'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => <button key={k} type="button" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div>
          {list.length === 0 ? <Empty title={data.accounts.length ? 'Nothing here' : 'No businesses yet'}>{data.accounts.length ? 'Try another filter.' : 'Profiles run on their schedule. Open Profiles and press “Find businesses”, or add one you know.'}</Empty>
            : <div className="abm-grid">{list.map((a) => (
              <button key={a.id} type="button" className={`abm-card ${isTodo(a) ? 'due' : ''}`} onClick={() => setOpen(a.id)}>
                <ScoreRing score={a.score} tier={a.tier} size={52} />
                <span className="abm-card-body">
                  <b>{a.name}</b>
                  <span className="abm-card-what">{a.brief?.what_they_do || a.industry || 'Not researched yet'}</span>
                  <span className="abm-card-meta">
                    <span className={`abm-tier t${a.tier}`}>Tier {a.tier}</span>
                    <span className={`abm-stage s-${stageGroup(a.stage)}`}>{STAGE[a.stage]}</span>
                    {a.follow_up_on && ['sent', 'follow_up'].includes(a.stage) && <span className={`abm-chip ${a.follow_up_on <= today() ? 'hot' : ''}`}><GIcon name="calendar" size={13} />{a.follow_up_on <= today() ? 'Follow up today' : `Follow up ${shortDate(a.follow_up_on)}`}</span>}
                    {a.opted_out && <span className="abm-chip">No contact</span>}
                    {a.area && <span className="abm-card-area">{a.area}</span>}
                  </span>
                </span>
                <GIcon name="chevron" size={16} className="abm-card-go" />
              </button>))}</div>}
          <p className="tiny muted">Map data © OpenStreetMap contributors.</p>
        </>
      )}

      {tab === 'emails' && <EmailsSent rows={data.sent} pool={data.pool} onOpen={(id) => { setTab('accounts'); setFilter('all'); setOpen(id) }} />}

      {tab === 'profiles' && (
        <div className="stack">
          <WeeklyMap map={data.map} reload={reload} />
          <button type="button" className="btn primary" onClick={() => setEdit({ name: '', offer: 'lunch', pitch: '', area: 'Lusaka', kinds: 'office=company\noffice=insurance\namenity=bank', needs: '', roles: '', checks: '', disqualify: '', every_hours: 24, max_cost_month_usd: 1, status: 'active' })}>New profile</button>
          {data.profiles.map((p) => (
            <div key={p.id} className="wanted-card">
              <div className="wanted-top"><b>{p.name}</b><span className="small muted">{p.status === 'active' ? `next step ${datetime(p.next_run_at)}` : 'Paused'}</span></div>
              {p.status === 'active' && String(p.last_error || '').startsWith('Stopped: ') && <p className="small warn-text">{p.last_error}</p>}
              <p className="small">{p.area} · {p.kinds.length} kinds of business · every {p.every_hours} h{seesMoney ? ` · research up to US$${Number(p.max_cost_month_usd).toFixed(2)}/month` : ''}</p>
              <p className="small muted">Ask for: {p.roles.join(', ') || '—'}</p>
              {p.offer === 'lunch' && <div className={`abm-auto ${p.auto_email ? 'on' : ''}`}>
                <span className="abm-auto-dot" aria-hidden />
                <span><b>Automatic emails {p.auto_email ? 'on' : 'off'}</b><small>{p.auto_email ? `Up to ${p.email_per_day} a day to Tier ${p.email_min_tier === 1 ? '1' : `1–${p.email_min_tier}`} offices with a public email · ${autoToday} sent today · weekdays 08:00–16:00` : 'Offices with a public email are emailed only after you switch this on.'}</small></span>
                {canAssign ? <button type="button" className="btn small" onClick={() => setMail({ id: p.id, auto_email: !!p.auto_email, email_subject: p.email_subject || '', email_body: p.email_body || '', email_followup: p.email_followup || '', email_per_day: p.email_per_day || 15, email_min_tier: p.email_min_tier || 2 })}>{p.auto_email ? 'Change' : 'Set up'}</button> : <span className="tiny muted">The founder switches this on.</span>}
              </div>}
              {p.fail_count > 0 && <p className="small" role="status">The last {p.fail_count} step{p.fail_count > 1 ? 's' : ''} failed: it waits longer before trying again. See Lead discovery → Runs.</p>}
              <div className="fm-actions">
                {data.map?.overpass_on !== false && <button type="button" className="btn small primary" disabled={!!busy} onClick={() => step(p, 'osm')}>{busy === p.id + 'osm' ? 'Looking…' : 'Find on the map'}</button>}
                <button type="button" className="btn small" disabled={!!busy} onClick={() => step(p, 'abm_web')}>{busy === p.id + 'abm_web' ? 'Searching…' : 'Find on the web'}</button>
                <button type="button" className="btn small" disabled={!!busy} onClick={() => step(p, 'company_site')}>{busy === p.id + 'company_site' ? 'Reading websites…' : 'Research 3 now'}</button>
                <button type="button" className="btn small" disabled={!!busy} onClick={() => step(p, 'abm_people')}>{busy === p.id + 'abm_people' ? 'Looking…' : 'Name decision-makers'}</button>
                <button type="button" className="btn small" onClick={() => setEdit({ ...p, kinds: p.kinds.join('\n'), needs: p.needs.join('\n'), roles: p.roles.join('\n'), checks: p.checks.join('\n'), disqualify: p.disqualify.join('\n') })}>Edit</button>
                <button type="button" className="btn ghost small" onClick={() => rpc('set_abm_profile', { p_id: p.id, p_status: p.status === 'active' ? 'paused' : 'active' }, p.status === 'active' ? 'Paused.' : 'Running again.')}>{p.status === 'active' ? 'Pause' : 'Resume'}</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === 'add' && (
        <div className="stack">
          <form className="card stack sr-form" onSubmit={async (e) => { e.preventDefault(); if (await rpc('add_business_account', { p_profile: data.profiles[0]?.id || null, payload: add }, 'Added and scored. With a website, it is researched on the next run.')) setAdd({ ...add, name: '', website: '', phone: '', email: '' }) }}>
            <h3 style={{ margin: 0 }}>Add a business you know</h3>
            <div className="sr-two">
              <label><span>Business name</span><input className="input" required maxLength={120} value={add.name} onChange={(e) => setAdd({ ...add, name: e.target.value })} /></label>
              <label><span>Website (optional)</span><input className="input" type="url" value={add.website} onChange={(e) => setAdd({ ...add, website: e.target.value })} placeholder="https://…" /></label>
              <label><span>Business phone (public)</span><input className="input" value={add.phone} onChange={(e) => setAdd({ ...add, phone: e.target.value })} /></label>
              <label><span>Business email (public)</span><input className="input" type="email" value={add.email} onChange={(e) => setAdd({ ...add, email: e.target.value })} /></label>
              <label><span>Area</span><input className="input" value={add.area} onChange={(e) => setAdd({ ...add, area: e.target.value })} /></label>
              <label><span>Kind (e.g. office=insurance)</span><input className="input" value={add.industry} onChange={(e) => setAdd({ ...add, industry: e.target.value })} /></label>
            </div>
            <button className="btn primary">Add</button>
          </form>
          <div className="card stack">
            <h3 style={{ margin: 0 }}>Import a CSV</h3>
            <p className="small muted">Our columns (<code>name, website, phone, email, area, industry</code>) or an Overpass Turbo export of OpenStreetMap, read as it is: the kind of business, address and the map link are kept. Up to 1,000 rows; duplicates are skipped. Imported businesses go through the same research, scoring, decision-makers, approval and follow-ups as the ones the machine finds.</p>
            <input type="file" accept=".csv,text/csv,text/plain" disabled={busy === 'import'} onChange={async (e) => {
              const f = e.target.files?.[0]; if (!f) return
              const rows = csvRows(await f.text()).map((r) => importRow(r)).filter(Boolean); e.target.value = ''
              if (!rows.length) return toast('No rows with a business name. The file needs a "name" column.', true)
              setBusy('import')
              let saved = 0; let dup = 0; let skipped = 0
              for (let i = 0; i < Math.min(rows.length, 1000); i += 100) {
                toast(`Importing ${i + 1}–${Math.min(i + 100, rows.length, 1000)} of ${Math.min(rows.length, 1000)}…`)
                const { data: res, error: er } = await supabase.rpc('import_business_accounts', { p_profile: data.profiles[0]?.id || null, p_rows: rows.slice(i, i + 100) })
                if (er) { toast(er.message, true); break }
                saved += res?.new || 0; dup += res?.duplicates || 0; skipped += res?.skipped || 0
              }
              setBusy('')
              toast(`Imported ${saved} new business${saved === 1 ? '' : 'es'}, ${dup} already known${skipped ? `, ${skipped} excluded by the profile` : ''}. Those with a website are researched on the next runs.`); reload()
            }} />
          </div>
        </div>
      )}

      {acc && <AccountSheet key={acc.id} a={acc} campaigns={data.campaigns} team={data.team} people={data.people.filter((x) => x.account_id === acc.id)} acts={data.acts.filter((x) => x.account_id === acc.id)} profile={data.profiles.find((p) => p.id === acc.profile_id)} rpc={rpc} onClose={() => setOpen(null)} />}

      {mail && (
        <div className="modal-backdrop" onClick={() => setMail(null)}>
          <form className="modal stack sr-form abm-mail" role="dialog" aria-modal="true" aria-label="Automatic emails" onClick={(e) => e.stopPropagation()} onSubmit={async (e) => {
            e.preventDefault()
            if (await rpc('set_abm_auto_email', { p_id: mail.id, payload: mail }, mail.auto_email ? 'Automatic emails are on. The first one goes out in office hours.' : 'Saved. Automatic emails are off.')) setMail(null)
          }}>
            <h3 style={{ margin: 0 }}>Automatic emails to offices</h3>
            <p className="small muted">When this is on, each researched office with a public email gets this email once, best score first, then one short follow-up if nobody replies. Weekdays 08:00–16:00 only, one every few minutes, up to your daily limit. Each email says why they got it and has an unsubscribe link. Replies come to hello@zamarket.shop.</p>
            <label className="abm-switch"><input type="checkbox" checked={mail.auto_email} onChange={(e) => setMail({ ...mail, auto_email: e.target.checked })} /><span>Send automatically (I approve this wording)</span></label>
            <label><span>Subject ({'{business}'} becomes their name)</span><input className="input" required maxLength={150} value={mail.email_subject} onChange={(e) => setMail({ ...mail, email_subject: e.target.value })} /></label>
            <label><span>The email</span><textarea className="input" rows={14} required value={mail.email_body} onChange={(e) => setMail({ ...mail, email_body: e.target.value })} /></label>
            <label><span>Follow-up, sent once if nobody replies (leave empty for none)</span><textarea className="input" rows={6} value={mail.email_followup} onChange={(e) => setMail({ ...mail, email_followup: e.target.value })} /></label>
            <div className="sr-two">
              <label><span>Most emails a day</span><input className="input" type="number" min="1" max="50" value={mail.email_per_day} onChange={(e) => setMail({ ...mail, email_per_day: e.target.value })} /></label>
              <label><span>Which offices</span><select className="input" value={mail.email_min_tier} onChange={(e) => setMail({ ...mail, email_min_tier: Number(e.target.value) })}><option value={1}>Tier 1 only</option><option value={2}>Tier 1 and 2</option><option value={3}>All tiers</option></select></label>
            </div>
            <div className="fm-actions"><button className="btn primary">Save</button><button type="button" className="btn ghost" onClick={() => setMail(null)}>Cancel</button></div>
          </form>
        </div>
      )}

      {edit && (
        <div className="modal-backdrop" onClick={() => setEdit(null)}>
          <form className="modal stack sr-form" role="dialog" aria-modal="true" aria-label="ABM profile" onClick={(e) => e.stopPropagation()} onSubmit={async (e) => {
            e.preventDefault()
            const payload = { ...edit, kinds: lines(edit.kinds), needs: lines(edit.needs), roles: lines(edit.roles), checks: lines(edit.checks), disqualify: lines(edit.disqualify) }
            if (await rpc('save_abm_profile', { payload }, 'Profile saved.')) setEdit(null)
          }}>
            <h3 style={{ margin: 0 }}>{edit.id ? 'Edit profile' : 'New profile'}</h3>
            <label><span>Name</span><input className="input" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></label>
            <div className="sr-two">
              <label><span>Offer</span><select className="input" value={edit.offer} onChange={(e) => setEdit({ ...edit, offer: e.target.value })}><option value="lunch">Office lunches</option><option value="fleet">Fleet vehicles</option><option value="bulk">Bulk orders</option><option value="partnership">Partnership</option><option value="vendor">Sellers to recruit</option></select></label>
              <label><span>Area</span><input className="input" value={edit.area} onChange={(e) => setEdit({ ...edit, area: e.target.value })} /></label>
            </div>
            <label><span>The offer in one or two sentences (goes in the first message)</span><textarea className="input" rows={2} maxLength={300} value={edit.pitch || ''} onChange={(e) => setEdit({ ...edit, pitch: e.target.value })} /></label>
            <label><span>Kinds of business (OpenStreetMap tags, one per line, e.g. office=insurance, amenity=bank)</span><textarea className="input" rows={4} value={edit.kinds} onChange={(e) => setEdit({ ...edit, kinds: e.target.value })} /></label>
            <label><span>Needs they may have (to check with them, never assumed)</span><textarea className="input" rows={3} value={edit.needs} onChange={(e) => setEdit({ ...edit, needs: e.target.value })} /></label>
            <label><span>Who decides (one per line)</span><textarea className="input" rows={3} value={edit.roles} onChange={(e) => setEdit({ ...edit, roles: e.target.value })} /></label>
            <label><span>What must be confirmed (questions to ask)</span><textarea className="input" rows={3} value={edit.checks} onChange={(e) => setEdit({ ...edit, checks: e.target.value })} /></label>
            <label><span>Rule out businesses with these words</span><textarea className="input" rows={2} value={edit.disqualify} onChange={(e) => setEdit({ ...edit, disqualify: e.target.value })} /></label>
            <div className="disc-weights">
              <label><span>Every (hours)</span><input className="input" type="number" min="1" max="336" value={edit.every_hours} onChange={(e) => setEdit({ ...edit, every_hours: e.target.value })} /></label>
              {seesMoney && <label><span>Research max US$/month</span><input className="input" type="number" min="0" max="100" step="0.5" value={edit.max_cost_month_usd} onChange={(e) => setEdit({ ...edit, max_cost_month_usd: e.target.value })} /></label>}
            </div>
            <div className="fm-actions"><button className="btn primary">Save</button><button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button></div>
          </form>
        </div>
      )}
    </div>
  )
}

// Every email sent to an office: who, when, whether it went, and what happened next.
const REPLY = { sent: 'No reply yet', follow_up: 'No reply yet', replied: 'Replied', meeting: 'Meeting', proposal: 'Proposal sent', won: 'Customer', lost: 'Lost', disqualified: 'Not a fit' }
// Is the scheduler running, and why is nothing going out? In plain words.
export function emailStatus(pool, nowMs = Date.now()) {
  if (!pool) return null
  const last = pool.last_run ? new Date(pool.last_run).getTime() : null
  const mins = last ? Math.round((nowMs - last) / 60000) : null
  const alive = mins !== null && mins <= 15
  const r = pool.last_result || {}
  const prof = (pool.profiles || []).find((x) => x.on) || (pool.profiles || [])[0] || null
  let tone = 'ok', head, why
  if (mins === null) { tone = 'warn'; head = 'No check recorded yet'; why = 'The scheduler leaves a note every 2 minutes. If this stays empty for more than 15 minutes after the update, the scheduler is not running: check Netlify (billing, and Functions → alert-tick).' }
  else if (!alive) { tone = 'bad'; head = `The scheduler last ran ${mins >= 120 ? `${Math.round(mins / 60)} hours` : `${mins} minutes`} ago`; why = 'It should run every 2 minutes, so it has stopped. Check Netlify: an unpaid invoice or a failed deploy stops scheduled functions. Open Netlify → Logs → Functions → alert-tick.' }
  else if (r.error) { tone = 'bad'; head = 'The scheduler runs, but the email step fails'; why = `Error: ${r.error}` }
  else if (!prof || !prof.on) { tone = 'warn'; head = 'Automatic emails are switched off'; why = 'Turn them on in the Profiles tab → Automatic emails.' }
  else if (!pool.sending_hours) { head = 'Waiting for office hours'; why = 'Emails go out Monday to Friday, 08:00 to 16:00 Lusaka time, so they land when offices read them.' }
  else if (prof.sent_today >= prof.per_day) { head = `Today's limit of ${prof.per_day} is reached`; why = 'More go out tomorrow from 08:00.' }
  else if (!prof.ready) { tone = 'warn'; head = 'No new offices to email'; why = 'Every office that qualifies has already had its email. New ones are emailed as soon as one qualifies.' }
  else { head = `Sending: ${prof.ready} office${prof.ready === 1 ? '' : 's'} waiting`; why = 'One email goes out every 2 minutes during office hours, up to the daily limit.' }
  return { tone, head, why, mins, prof }
}

function EmailPool({ pool }) {
  const st = emailStatus(pool)
  if (!st) return <div className="card small muted">Run SQL 67 in Supabase to see whether the scheduler is running and why emails are or aren't going out.</div>
  const p = st.prof
  return (
    <section className={`card abm-pool ${st.tone}`} aria-live="polite">
      <div className="abm-pool-head">
        <span className={`abm-pool-dot ${st.tone}`} aria-hidden="true" />
        <div><b>{st.head}</b><p className="small muted">{st.why}</p></div>
        <small className="muted">{st.mins === null ? '' : st.mins <= 1 ? 'Checked just now' : `Checked ${st.mins} min ago`}</small>
      </div>
      {p && (
        <div className="abm-pool-grid">
          <div><b>{p.ready}</b><span>ready to email now</span></div>
          <div><b>{p.sent_today}</b><span>sent today of {p.per_day}</span></div>
          <div><b>{p.emailed}</b><span>already emailed</span></div>
          <div><b>{p.no_email}</b><span>right tier, no email address yet</span></div>
          <div><b>{p.lower_tier}</b><span>have an email, but below tier {p.min_tier}</span></div>
          <div><b>{p.unsubscribed}</b><span>unsubscribed</span></div>
        </div>
      )}
      {p && !p.ready && p.ready_if_tier_3 > 0 && (
        <p className="small">{p.ready_if_tier_3} more office{p.ready_if_tier_3 === 1 ? '' : 's'} would qualify if you also email tier 3: Profiles tab → Automatic emails → Change → Which offices: "All tiers".</p>
      )}
      {p && !p.ready && p.no_email > 0 && (
        <p className="small">{p.no_email} good offices have no email address. Call them instead: they are in the Businesses tab, filter "Tier 1".</p>
      )}
    </section>
  )
}

function EmailsSent({ rows, pool, onOpen }) {
  const [show, setShow] = useState('all')
  if (rows === null) return <div className="card small muted">Run SQL 61 in Supabase to see the emails sent to offices here.</div>
  const state = (r) => r.sent_at ? 'sent' : r.attempts >= 5 ? 'failed' : r.error ? 'retrying' : 'waiting'
  const replied = (r) => ['replied', 'meeting', 'proposal', 'won'].includes(r.stage)
  const day = today()
  const counts = {
    today: rows.filter((r) => String(r.at).slice(0, 10) === day).length,
    sent: rows.filter((r) => state(r) === 'sent').length,
    replied: rows.filter(replied).length,
    stopped: rows.filter((r) => r.opted_out).length,
    failed: rows.filter((r) => state(r) === 'failed').length,
  }
  const list = rows.filter((r) => show === 'all' || (show === 'replied' ? replied(r) : show === 'call' ? (['sent', 'follow_up'].includes(r.stage) && r.follow_up_on && r.follow_up_on <= day) : show === 'problems' ? ['failed', 'retrying'].includes(state(r)) || r.opted_out : true))
  return (
    <div className="stack">
      <EmailPool pool={pool} />
      <div className="abm-kpis">
        <div><span>Sent today</span><b>{counts.today}</b><small>of the daily limit</small></div>
        <div><span>Emails sent</span><b>{counts.sent}</b><small>last 60 days</small></div>
        <div className={counts.replied ? 'hot' : ''}><span>Replied</span><b>{counts.replied}</b><small>{counts.sent ? `${Math.round((counts.replied / counts.sent) * 100)}% of emails sent` : 'no emails yet'}</small></div>
        <div><span>Unsubscribed or failed</span><b>{counts.stopped + counts.failed}</b><small>{counts.stopped} unsubscribed · {counts.failed} failed</small></div>
      </div>
      <div className="sr-kinds">{[['all', 'All'], ['call', 'Call today (no reply)'], ['replied', 'Replied'], ['problems', 'Problems']].map(([k, l]) => <button key={k} type="button" className={show === k ? 'on' : ''} onClick={() => setShow(k)}>{l}</button>)}</div>
      {list.length === 0
        ? <Empty title={rows.length ? 'Nothing here' : 'No emails sent yet'}>{rows.length ? 'Try another filter.' : 'When automatic emails are on, each email to an office appears here the moment it is queued.'}</Empty>
        : <ul className="abm-sent">{list.map((r) => { const st = state(r); return (
          <li key={r.id}>
            <button type="button" disabled={!r.account_id} onClick={() => r.account_id && onOpen(r.account_id)}>
              <span className="abm-sent-who"><b>{r.business}</b><small>{r.email}</small></span>
              <span className="abm-sent-when"><small>{st === 'sent' ? 'Sent' : 'Queued'}</small>{datetime(r.sent_at || r.at)}</span>
              <span className={`abm-badge ${st === 'sent' ? 'confirmed' : st === 'waiting' ? '' : 'found'}`} title={r.error || ''}>{st === 'sent' ? 'Sent' : st === 'waiting' ? 'Sending…' : st === 'retrying' ? 'Retrying' : 'Failed'}</span>
              <span className={`abm-stage s-${r.opted_out ? 'closed' : stageGroup(r.stage)}`}>{r.opted_out ? 'Unsubscribed' : r.stage && ['sent', 'follow_up'].includes(r.stage) && r.follow_up_on && r.follow_up_on <= day ? 'Call today' : REPLY[r.stage] || 'No reply yet'}</span>
            </button>
          </li>) })}</ul>}
      <p className="tiny muted">“Sent” means our email service accepted it. To see whether it reached the inbox or was opened, open resend.com → Emails. Replies arrive at hello@zamarket.shop: open the business and tap “They replied”.</p>
    </div>
  )
}

// The weekly OpenStreetMap Zambia download (GitHub job → /api/osm-ingest).
function WeeklyMap({ map, reload }) {
  const toast = useToast()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  if (!map) return <div className="card small muted">Run SQL 54 in Supabase to switch on the weekly map download.</div>
  const last = map.last || {}
  const make = async () => {
    if (map.key_made_at && !window.confirm('Make a new key? The old one stops working, so the GitHub secret must be updated with the new one.')) return
    setBusy(true)
    const { data, error } = await supabase.rpc('osm_ingest_new_key')
    setBusy(false)
    if (error) return toast(error.message, true)
    setKey(data); reload()
  }
  return (
    <div className="card stack">
      <div className="wanted-top"><b>Weekly map download (all of Zambia, free)</b><span className={`badge small ${last.at ? 'ok' : ''}`}>{last.at ? 'Working' : map.key_made_at ? 'Waiting for the first run' : 'Not set up'}</span></div>
      <p className="small muted">Every Monday a GitHub job downloads Zambia's OpenStreetMap data from Geofabrik, picks out the kinds of business in your active profiles (inside each profile's area) and adds the new ones here. They are then researched, scored and drafted like any other. No Overpass server is used, so it can't be blocked. Map data © OpenStreetMap contributors (ODbL).</p>
      {last.at && <p className="small">Last run {datetime(last.at)}: {last.found || 0} matched, <b>{last.new || 0} new</b>, {last.duplicates || 0} already known ({map.total_new} added in total).</p>}
      {key
        ? <div className="stack">
            <p className="small"><b>Copy this key now. It is shown only once.</b></p>
            <code className="brief-body" style={{ wordBreak: 'break-all' }}>{key}</code>
            <div className="fm-actions"><button type="button" className="btn small primary" onClick={() => navigator.clipboard?.writeText(key).then(() => toast('Copied'), () => toast('Select and copy it by hand', true))}>Copy</button></div>
            <ol className="small">
              <li>On GitHub open the zamarket repository → Settings → Secrets and variables → Actions → New repository secret.</li>
              <li>Name: <code>OSM_INGEST_KEY</code>. Secret: paste the key. Save.</li>
              <li>Actions tab → “OpenStreetMap Zambia (weekly)” → Run workflow. In about 3 minutes the businesses appear in Accounts.</li>
            </ol>
          </div>
        : map.founder && <div className="fm-actions"><button type="button" className="btn small" disabled={busy} onClick={make}>{busy ? 'Making…' : map.key_made_at ? 'Make a new key' : 'Set up: make the key for GitHub'}</button>{map.key_made_at && <span className="tiny muted">Key made {datetime(map.key_made_at)}</span>}</div>}
    </div>
  )
}

// One business, laid out as a calm side panel: who they are, where they are on
// the road, the one thing to do next, then the details in their own cards.
function AccountSheet({ a, campaigns, team, people = [], acts, profile, rpc, onClose }) {
  const { role } = useAuth()
  const canApprove = role === 'founder' || role === 'ops'
  const [draft, setDraft] = useState(a.draft || '')
  const [campaign, setCampaign] = useState(a.acquisition_campaign_id || '')
  const [action, setAction] = useState(a.acquisition_next_action || '')
  const [due, setDue] = useState(a.acquisition_due_on || '')
  const [booking, setBooking] = useState('')
  const [owner, setOwner] = useState(a.acquisition_owner_id || '')
  const [cost, setCost] = useState('')
  const [person, setPerson] = useState(null)
  const [adj, setAdj] = useState({ n: a.adjust || 0, note: '' })
  const [adjOpen, setAdjOpen] = useState(false)
  const b = a.brief || {}
  const mayContact = !a.opted_out && !['won', 'lost', 'disqualified'].includes(a.stage)
  const phoneOk = /^[+0-9 ()-]{9,}$/.test(String(a.phone || ''))
  const preApproval = ['discovered', 'researched', 'approved', 'channel_verified', 'message_ready'].includes(a.stage)
  const sending = ['outreach_approved', 'sent', 'follow_up'].includes(a.stage)
  const at = ROAD.findIndex(([, list]) => list.includes(a.stage))
  const named = people.filter((x) => ['found', 'confirmed'].includes(x.status)).length
  const unverified = b.unverified || []

  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const esc = (e) => { if (e.key === 'Escape') closeRef.current() }
    document.addEventListener('keydown', esc)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.removeEventListener('keydown', esc); document.body.style.overflow = prev }
  }, [])

  // The one thing to do next, in words, for the stage they are at.
  const next = !mayContact
    ? (a.stage === 'won' ? { title: 'Customer', text: 'This office is a customer. Link each paid booking below so the sale is credited.' }
      : a.opted_out ? { title: 'No more contact', text: 'They asked not to be contacted. Nothing will be sent to them again.' }
        : { title: 'Closed', text: `Marked ${STAGE[a.stage].toLowerCase()}.` })
    : preApproval ? { title: canApprove ? 'Approve the first message' : 'Get the message right', text: canApprove ? 'Read the message below, change anything you like, then approve it.' : 'Edit the message below until it is right. The founder approves it before it is sent.' }
      : a.stage === 'outreach_approved' ? { title: 'Send the message', text: 'It is approved. Email it from here, or send it on WhatsApp or by phone, then tap “I sent it”.' }
        : sending ? { title: a.follow_up_on && a.follow_up_on <= today() ? 'Follow up today' : `Follow up ${a.follow_up_on ? shortDate(a.follow_up_on) : 'soon'}`, text: 'Check in once, kindly. If they answer, tap “They replied”.' }
          : a.stage === 'replied' ? { title: 'They replied', text: 'Arrange a short meeting or a tasting, then send the proposal.' }
            : a.stage === 'meeting' ? { title: 'Meeting arranged', text: 'After the meeting, send the proposal.' }
              : { title: 'Proposal sent', text: 'When they sign up, tap Won and note what they took.' }

  return (
    <div className="abm-back" onClick={onClose}>
      <aside className="abm-sheet" role="dialog" aria-modal="true" aria-label={a.name} onClick={(e) => e.stopPropagation()}>
        <header className="abm-sheet-head">
          <ScoreRing score={a.score} tier={a.tier} size={64} />
          <div className="abm-title">
            <h2>{a.name}</h2>
            <p><span className={`abm-tier t${a.tier}`}>Tier {a.tier} · {a.tier === 1 ? 'best fit' : a.tier === 2 ? 'good fit' : 'weak fit'}</span>{[a.address || a.area, b.what_they_do ? null : a.industry].filter(Boolean).join(' · ') || 'Lusaka'}</p>
          </div>
          <button type="button" className="abm-x" onClick={onClose} aria-label="Close">×</button>
        </header>

        <div className="abm-sheet-body">
          <div className="abm-contact">
            {phoneOk && <a href={`tel:${a.phone}`}><GIcon name="phone" size={16} />{a.phone}</a>}
            {phoneOk && <a href={`https://wa.me/${waNumber(a.phone)}`} target="_blank" rel="noreferrer"><GIcon name="whatsapp" size={16} />WhatsApp</a>}
            {a.email && <a href={`mailto:${a.email}`}><GIcon name="share" size={16} />{a.email}</a>}
            {a.website && <a href={a.website} target="_blank" rel="noreferrer noopener"><GIcon name="link" size={16} />Website</a>}
            {!phoneOk && !a.email && !a.website && <span className="abm-none">No public phone, email or website found yet</span>}
          </div>

          {at >= 0
            ? <ol className="abm-road" aria-label={`Stage: ${STAGE[a.stage]}`}>
                {ROAD.map(([label], i) => <li key={label} className={i < at ? 'done' : i === at ? 'now' : ''}><span className="dot" aria-hidden>{i < at ? '✓' : i + 1}</span><span>{label}</span></li>)}
              </ol>
            : <div className={`abm-closed s-${stageGroup(a.stage)}`}>{STAGE[a.stage] || 'Closed'}</div>}

          <section className={`abm-next ${mayContact ? '' : 'quiet'}`}>
            <span className="abm-label">Next step</span>
            <h3>{next.title}</h3>
            <p>{next.text}</p>
            {mayContact && <div className="abm-actions">
              {preApproval && canApprove && <button type="button" className="btn primary" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'outreach_approved' }, 'Approved. Now send it: email from here, or WhatsApp / call yourself.')}>Approve message</button>}
              {sending && a.email && <button type="button" className="btn primary" onClick={() => rpc('email_account', { p_id: a.id }, `Queued to ${a.email}. A follow-up reminder is set.`)}>Email it</button>}
              {sending && phoneOk && draft === a.draft && <a className="btn" href={`https://wa.me/${waNumber(a.phone)}?text=${encodeURIComponent(a.draft || '')}`} target="_blank" rel="noreferrer">Open WhatsApp</a>}
              {a.stage === 'outreach_approved' && <button type="button" className="btn" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'sent' }, 'Marked as sent. Follow-up reminder set.')}>I sent it</button>}
              {['sent', 'follow_up'].includes(a.stage) && a.follow_up_on && <button type="button" className="btn" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'follow_up' }, 'Follow-up recorded.')}>I followed up</button>}
              {['replied', 'meeting'].includes(a.stage) && <button type="button" className="btn" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: a.stage === 'replied' ? 'meeting' : 'proposal' }, 'Updated.')}>{a.stage === 'replied' ? 'Meeting arranged' : 'Proposal sent'}</button>}
              {['replied', 'meeting', 'proposal'].includes(a.stage) && <button type="button" className="btn primary" onClick={() => { const n = window.prompt('What did they sign up for? (e.g. 12 lunches a day)'); if (n !== null) rpc('set_account_stage', { p_id: a.id, p_stage: 'won', p_note: n }, 'Won!') }}>Won</button>}
              {!['replied', 'meeting', 'proposal'].includes(a.stage) && <button type="button" className="btn ghost" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'replied' }, 'Replied: now an office lead in Customer Finder.')}>They replied</button>}
            </div>}
          </section>

          {mayContact && (
            <section className="abm-box">
              <div className="abm-box-head"><h4>First message</h4><span>Facts only · edit freely</span></div>
              <textarea className="abm-msg" rows={8} value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="First message" />
              {draft !== a.draft && <div className="abm-actions"><button type="button" className="btn small primary" onClick={() => rpc('save_account_draft', { p_id: a.id, p_draft: draft }, 'Message saved.')}>Save message</button><button type="button" className="btn small ghost" onClick={() => setDraft(a.draft || '')}>Undo changes</button></div>}
            </section>
          )}

          <div className="abm-two">
            <section className="abm-box">
              <div className="abm-box-head"><h4>About them</h4></div>
              <dl className="abm-dl">
                <div><dt>What they do</dt><dd>{b.what_they_do || 'Not researched yet'}</dd></div>
                <div><dt>Why they may fit</dt><dd>{b.why_relevant || '—'}</dd></div>
                <div><dt>Ask for</dt><dd>{(b.ask_for || []).join(', ') || '—'}</dd></div>
              </dl>
            </section>
            <section className="abm-box">
              <div className="abm-box-head"><h4>Still to check with them</h4><span>{unverified.length}</span></div>
              {unverified.length
                ? <ul className="abm-checks">{unverified.map((u, i) => <li key={i}>{u}</li>)}</ul>
                : <p className="abm-none">Nothing open. Confirm the details in your first conversation anyway.</p>}
            </section>
          </div>

          <section className="abm-box">
            <div className="abm-box-head"><h4>Who decides</h4><span>{named} named</span></div>
            {people.length === 0
              ? <p className="abm-none">Nobody named yet. The machine looks on their own website, then the web, and keeps a name only when a page names that person in the role.</p>
              : <ul className="abm-people2">{people.map((x) => (
                <li key={x.id} className={x.status}>
                  <span className="abm-avatar" aria-hidden>{initials(x.name)}</span>
                  <span className="abm-person">
                    <b>{x.name}</b>
                    <small>{x.role}{x.source_url !== 'manual' && <> · <a href={x.source_url} target="_blank" rel="noreferrer noopener" title={x.quote}>where we saw it</a></>}</small>
                  </span>
                  <span className={`abm-badge ${x.status}`}>{x.status === 'confirmed' ? 'Confirmed' : x.status === 'found' ? 'Not yet confirmed' : x.status === 'left' ? 'Has left' : 'Marked wrong'}</span>
                  <span className="abm-person-act">
                    {x.status === 'found' && <button type="button" className="btn small" onClick={() => rpc('set_account_contact', { p_account: a.id, p_id: x.id, payload: { status: 'confirmed' } }, 'Confirmed.')}>Confirm</button>}
                    {['found', 'confirmed'].includes(x.status) && <button type="button" className="btn small ghost" onClick={() => rpc('set_account_contact', { p_account: a.id, p_id: x.id, payload: { status: 'left' } }, 'Noted.')}>Has left</button>}
                    <button type="button" className="btn small ghost" onClick={() => rpc('set_account_contact', { p_account: a.id, p_id: x.id, payload: { status: 'delete' } }, 'Removed.')}>Remove</button>
                  </span>
                </li>))}</ul>}
            {person
              ? <form className="abm-form three" onSubmit={async (e) => { e.preventDefault(); if (await rpc('set_account_contact', { p_account: a.id, p_id: null, payload: person }, 'Added.')) setPerson(null) }}>
                  <label><span>Name</span><input className="input" required value={person.name} onChange={(e) => setPerson({ ...person, name: e.target.value })} /></label>
                  <label><span>Role</span><input className="input" required value={person.role} onChange={(e) => setPerson({ ...person, role: e.target.value })} /></label>
                  <label><span>Where you saw it (optional)</span><input className="input" type="url" value={person.url} onChange={(e) => setPerson({ ...person, url: e.target.value })} /></label>
                  <div className="abm-actions"><button className="btn small primary">Add</button><button type="button" className="btn small ghost" onClick={() => setPerson(null)}>Cancel</button></div>
                </form>
              : <button type="button" className="abm-add" onClick={() => setPerson({ name: '', role: '', url: '' })}>+ Add a person you know</button>}
          </section>

          {profile?.offer === 'lunch' && !a.opted_out && !['lost', 'disqualified'].includes(a.stage) && (
            <section className="abm-box">
              <div className="abm-box-head"><h4>Office lunch follow-up</h4><span>Shows in Today</span></div>
              <form className="abm-form" onSubmit={(e) => {
                e.preventDefault()
                void rpc('save_office_acquisition', { p_account: a.id, p_campaign: campaign, p_action: action, p_due: due, p_owner: canApprove ? owner || null : null }, 'Follow-up saved to Today.')
              }}>
                <label><span>Campaign</span><select className="input" required value={campaign} onChange={(e) => setCampaign(e.target.value)}>
                  <option value="">Choose an active campaign</option>
                  {campaigns.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select></label>
                {canApprove && <label><span>Owner</span><select className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>
                  <option value="">Keep current owner, or me</option>
                  {team.map((item) => <option key={item.id} value={item.id}>{item.full_name || 'Team member'}</option>)}
                </select></label>}
                <label className="wide"><span>Next action</span><input className="input" required minLength={3} maxLength={180} value={action} onChange={(e) => setAction(e.target.value)} placeholder="e.g. Drop the menu at reception and ask for the HR manager" /></label>
                <label><span>Due date</span><input className="input" required type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
                <div className="abm-actions end"><button className="btn primary" type="submit">Save follow-up</button></div>
              </form>
              {canApprove && a.acquisition_campaign_id && <form className="abm-form abm-paid" onSubmit={async (e) => {
                e.preventDefault()
                if (await rpc('credit_office_booking', { p_account: a.id, p_plan_number: Number(booking), p_variable_cost: cost === '' ? null : Number(cost) }, 'Paid booking linked to this office.')) { setBooking(''); setCost('') }
              }}>
                <span className="abm-label wide">They booked and paid</span>
                <label><span>Lunch booking number</span><input className="input" required inputMode="numeric" pattern="[0-9]+" maxLength={10} value={booking} onChange={(e) => setBooking(e.target.value)} /></label>
                <label><span>Actual costs in K (optional)</span><input className="input" type="number" min="0" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} /></label>
                <div className="abm-actions end"><button className="btn" type="submit">Link paid booking</button></div>
              </form>}
            </section>
          )}

          <section className="abm-box">
            <div className="abm-box-head"><h4>Why {a.score}?</h4><span>{(a.breakdown || []).reduce((t, x) => t + Number(x.points || 0), 0)} from research{a.adjust ? ` · ${a.adjust > 0 ? '+' : ''}${a.adjust} by hand` : ''}</span></div>
            <ul className="abm-score">{(a.breakdown || []).map((x) => (
              <li key={x.part} title={x.why}>
                <span className="abm-score-name">{x.part}</span>
                <span className="abm-score-bar"><span style={{ width: `${x.of ? (x.points / x.of) * 100 : 0}%` }} /></span>
                <span className="abm-score-n">{x.points}<small>/{x.of}</small></span>
                <small className="abm-score-why">{x.why}</small>
              </li>))}</ul>
            {adjOpen
              ? <form className="abm-form three" onSubmit={(e) => { e.preventDefault(); rpc('adjust_account_score', { p_id: a.id, p_adjust: Number(adj.n), p_note: adj.note }, 'Score adjusted and noted.') }}>
                  <label><span>Move by (−30 to +30)</span><input className="input" type="number" min="-30" max="30" value={adj.n} onChange={(e) => setAdj({ ...adj, n: e.target.value })} /></label>
                  <label className="wide2"><span>Why (kept in the history)</span><input className="input" required value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} placeholder="e.g. I know the office manager" /></label>
                  <div className="abm-actions"><button className="btn small primary">Adjust</button><button type="button" className="btn small ghost" onClick={() => setAdjOpen(false)}>Cancel</button></div>
                </form>
              : <button type="button" className="abm-add" onClick={() => setAdjOpen(true)}>Adjust the score with a reason</button>}
          </section>

          {(a.facts || []).length > 0 && (
            <details className="abm-box abm-fold">
              <summary><h4>Facts found</h4><span>{a.facts.length}, each with its source</span></summary>
              <ul className="abm-facts">{a.facts.map((f, i) => <li key={i}><p>{f.fact}</p>{f.quote && <blockquote>“{f.quote}”</blockquote>}<a href={f.url} target="_blank" rel="noreferrer noopener">Source</a></li>)}</ul>
            </details>
          )}

          {acts.length > 0 && (
            <details className="abm-box abm-fold">
              <summary><h4>History</h4><span>{acts.length}</span></summary>
              <ol className="abm-timeline">{acts.map((x) => <li key={x.id}><time>{datetime(x.created_at)}</time><span>{x.kind.replace(/_/g, ' ')}{x.detail ? `: ${x.detail}` : ''}</span></li>)}</ol>
            </details>
          )}

          <footer className="abm-foot">
            {mayContact && <button type="button" className="btn small ghost" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'lost' }, 'Marked lost.')}>Lost</button>}
            {mayContact && <button type="button" className="btn small ghost" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'disqualified' }, 'Marked not a fit.')}>Not a fit</button>}
            {!a.opted_out && <button type="button" className="btn small ghost" onClick={() => { if (window.confirm('They asked not to be contacted? Nothing will go to them again.')) rpc('set_account_stage', { p_id: a.id, p_stage: 'opted_out' }, 'Done: no more contact.') }}>Asked not to be contacted</button>}
            {profile && <span className="abm-none">Profile: {profile.name}</span>}
          </footer>
        </div>
      </aside>
    </div>
  )
}
