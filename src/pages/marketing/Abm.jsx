import { useMemo, useState } from 'react'
import { useOpenParam } from '../../lib/useOpenParam'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { useData } from '../../lib/useData'
import { datetime } from '../../lib/format'
import { Loading, Empty, useToast } from '../../components/ui'
import { waNumber } from '../../lib/phone'
import { followRun, OUTCOME, importRow } from '../../lib/machine'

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
  const [busy, setBusy] = useState('')
  const [add, setAdd] = useState({ name: '', website: '', phone: '', email: '', area: 'Lusaka', industry: '' })
  const { data, error, loading, reload } = useData(async () => {
    const [a, p, acts, people, map, campaigns, team] = await Promise.all([
      supabase.from('business_accounts').select('*').order('score', { ascending: false }).limit(500),
      supabase.rpc('mk_abm_profiles'),
      supabase.from('account_activities').select('*').order('created_at', { ascending: false }).limit(300),
      supabase.from('account_contacts').select('*').order('created_at'),
      supabase.rpc('osm_extract_status'),
      supabase.from('campaigns').select('id,name').eq('status', 'active').eq('goal', 'customers').order('name'),
      canAssign ? supabase.from('profiles').select('id,full_name').in('role', ['founder', 'ops', 'marketing']).order('full_name') : { data: [] },
    ])
    for (const x of [a, p, acts, campaigns, team]) if (x.error) throw new Error(/relation .* does not exist|schema cache/i.test(x.error.message) ? 'The acquisition database update is missing. Ask your administrator to apply SQL 57.' : x.error.message)
    return { team: team.data || [], campaigns: campaigns.data || [], accounts: a.data || [], profiles: p.data || [], acts: acts.data || [], people: people.error ? [] : people.data || [], map: map.error ? null : map.data }
  }, [canAssign])
  // a notification's link: open that business
  useOpenParam(!!data, (id) => { setTab('accounts'); setOpen(id) })

  const list = useMemo(() => (data?.accounts || []).filter((a) => {
    if (filter === 'todo') return a.stage === 'message_ready' || ((a.stage === 'sent' || a.stage === 'follow_up') && a.follow_up_on && a.follow_up_on <= today())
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
  const counts = { found: data.accounts.length, t1: data.accounts.filter((a) => a.tier === 1).length, working: data.accounts.filter((a) => ['sent', 'follow_up', 'replied', 'meeting', 'proposal'].includes(a.stage)).length, won: data.accounts.filter((a) => a.stage === 'won').length }

  return (
    <div className="stack disc">
      <div className="wanted-stats">
        <div><b>{counts.found}</b><span>businesses found · {counts.t1} Tier 1</span></div>
        <div><b>{counts.working}</b><span>in conversation</span></div>
        <div><b>{counts.won}</b><span>won</span></div>
      </div>
      <div className="sr-kinds" role="tablist">
        {[['accounts', 'Accounts'], ['profiles', 'Profiles'], ['add', 'Add a business']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'accounts' && (
        <>
          <div className="sr-kinds">{[['todo', 'To do today'], ['tier1', 'Tier 1'], ['working', 'In progress'], ['closed', 'Closed'], ['all', 'All']].map(([k, l]) => <button key={k} type="button" className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{l}</button>)}</div>
          {list.length === 0 ? <Empty title={data.accounts.length ? 'Nothing here' : 'No businesses yet'}>{data.accounts.length ? 'Try another filter.' : 'Profiles run on their schedule. Open Profiles and press “Find businesses”, or add one you know.'}</Empty>
            : <div className="wanted-list">{list.map((a) => (
              <button key={a.id} type="button" className="wanted-card disc-acc" onClick={() => setOpen(a.id)}>
                <div className="wanted-top"><b>{a.name}</b><span className={`disc-pri ${a.tier === 1 ? 'disc-high' : a.tier === 2 ? 'disc-prom' : 'disc-low'}`}>{a.score} · Tier {a.tier}</span></div>
                <span className="small muted">{[a.brief?.what_they_do, a.area].filter(Boolean).join(' · ')}</span>
                <span className="small">{STAGE[a.stage]}{a.follow_up_on && ['sent', 'follow_up'].includes(a.stage) ? ` · follow up ${a.follow_up_on <= today() ? 'today' : a.follow_up_on}` : ''}{a.opted_out ? ' · asked not to be contacted' : ''}</span>
              </button>))}</div>}
          <p className="tiny muted">Map data © OpenStreetMap contributors.</p>
        </>
      )}

      {tab === 'profiles' && (
        <div className="stack">
          <WeeklyMap map={data.map} reload={reload} />
          <button type="button" className="btn primary" onClick={() => setEdit({ name: '', offer: 'lunch', pitch: '', area: 'Lusaka', kinds: 'office=company\noffice=insurance\namenity=bank', needs: '', roles: '', checks: '', disqualify: '', every_hours: 24, max_cost_month_usd: 1, status: 'active' })}>New profile</button>
          {data.profiles.map((p) => (
            <div key={p.id} className="wanted-card">
              <div className="wanted-top"><b>{p.name}</b><span className="small muted">{p.status === 'active' ? `next step ${datetime(p.next_run_at)}` : 'Paused'}</span></div>
              <p className="small">{p.area} · {p.kinds.length} kinds of business · every {p.every_hours} h{seesMoney ? ` · research up to US$${Number(p.max_cost_month_usd).toFixed(2)}/month` : ''}</p>
              <p className="small muted">Ask for: {p.roles.join(', ') || '—'}</p>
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
  const b = a.brief || {}
  const mayContact = !a.opted_out && !['won', 'lost', 'disqualified'].includes(a.stage)
  const phoneOk = /^[+0-9 ()-]{9,}$/.test(String(a.phone || ''))
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal stack" role="dialog" aria-modal="true" aria-label={a.name} onClick={(e) => e.stopPropagation()}>
        <div className="wanted-top"><h3 style={{ margin: 0 }}>{a.name}</h3><span className={`disc-pri ${a.tier === 1 ? 'disc-high' : a.tier === 2 ? 'disc-prom' : 'disc-low'}`}>{a.score} · Tier {a.tier}</span></div>
        <p className="small muted">{STAGE[a.stage]} · {[a.address || a.area, a.phone, a.email].filter(Boolean).join(' · ')}{a.website ? ' · ' : ''}{a.website && <a href={a.website} target="_blank" rel="noreferrer noopener">website</a>}</p>
        {profile?.offer === 'lunch' && <details open>
          <summary><b>Office lunch follow-up</b></summary>
          {!a.opted_out && !['lost', 'disqualified'].includes(a.stage) && <form className="stack" onSubmit={(e) => {
            e.preventDefault()
            void rpc('save_office_acquisition', { p_account: a.id, p_campaign: campaign, p_action: action, p_due: due, p_owner: canApprove ? owner || null : null }, 'Follow-up saved to Today.')
          }}>
            <label>Campaign<select className="input" required value={campaign} onChange={(e) => setCampaign(e.target.value)}>
              <option value="">Choose an active campaign</option>
              {campaigns.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select></label>
            {canApprove && <label>Owner<select className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Keep current owner or assign to me</option>
              {team.map((item) => <option key={item.id} value={item.id}>{item.full_name || 'Team member'}</option>)}
            </select></label>}
            <label>Next action<input className="input" required minLength={3} maxLength={180} value={action} onChange={(e) => setAction(e.target.value)} /></label>
            <label>Due date<input className="input" required type="date" value={due} onChange={(e) => setDue(e.target.value)} /></label>
            <button className="btn small" type="submit">Save follow-up</button>
          </form>}
          {canApprove && a.acquisition_campaign_id && <form className="fm-actions" onSubmit={async (e) => {
            e.preventDefault()
            if (await rpc('credit_office_booking', { p_account: a.id, p_plan_number: Number(booking), p_variable_cost: cost === '' ? null : Number(cost) }, 'Paid booking linked to this office.')) { setBooking(''); setCost('') }
          }}>
            <label>Paid lunch booking number<input className="input" required inputMode="numeric" pattern="[0-9]+" maxLength={10} value={booking} onChange={(e) => setBooking(e.target.value)} /></label>
            <label>Actual variable costs in K (optional)<input className="input" type="number" min="0" step="0.01" value={cost} onChange={(e) => setCost(e.target.value)} /></label>
            <small>Include fulfillment, delivery, commission and allocated acquisition costs for the cash received.</small>
            <button className="btn small" type="submit">Save paid booking</button>
          </form>}
        </details>}
        <details open><summary className="small"><b>Brief</b></summary>
          <ul className="disc-why small">
            <li><b>What they do:</b> {b.what_they_do}</li>
            <li><b>Why they may fit:</b> {b.why_relevant}</li>
            <li><b>Ask for:</b> {(b.ask_for || []).join(', ') || '—'}</li>
            <li><b>Still to check with them:</b> {(b.unverified || []).join(' · ') || '—'}</li>
            <li><b>Next:</b> {b.next}</li>
          </ul>
        </details>
        <details open={people.length > 0}><summary className="small"><b>Who decides</b> ({people.filter((x) => ['found', 'confirmed'].includes(x.status)).length} named)</summary>
          {people.length === 0
            ? <p className="small muted">Nobody named yet. The server looks on their own website first, then the web, and keeps a name only when a page names that person in the role.</p>
            : <ul className="abm-people small">{people.map((x) => (
              <li key={x.id}>
                <b>{x.name}</b> · {x.role}{x.status === 'confirmed' ? ' · confirmed' : x.status === 'wrong' ? ' · marked wrong' : x.status === 'left' ? ' · has left' : ''}
                {x.source_url !== 'manual' && <> · <a href={x.source_url} target="_blank" rel="noreferrer noopener" title={x.quote}>source</a></>}
                {x.status === 'found' && <button type="button" className="btn ghost small" onClick={() => rpc('set_account_contact', { p_account: a.id, p_id: x.id, payload: { status: 'confirmed' } }, 'Confirmed.')}>Confirm</button>}
                {['found', 'confirmed'].includes(x.status) && <button type="button" className="btn ghost small" onClick={() => rpc('set_account_contact', { p_account: a.id, p_id: x.id, payload: { status: 'left' } }, 'Noted.')}>Has left</button>}
                <button type="button" className="btn ghost small" onClick={() => rpc('set_account_contact', { p_account: a.id, p_id: x.id, payload: { status: 'delete' } }, 'Removed.')}>Remove</button>
              </li>))}</ul>}
          {person
            ? <form className="fm-actions" onSubmit={async (e) => { e.preventDefault(); if (await rpc('set_account_contact', { p_account: a.id, p_id: null, payload: person }, 'Added.')) setPerson(null) }}>
                <input className="input" required placeholder="Name" value={person.name} onChange={(e) => setPerson({ ...person, name: e.target.value })} />
                <input className="input" required placeholder="Role" value={person.role} onChange={(e) => setPerson({ ...person, role: e.target.value })} />
                <input className="input" type="url" placeholder="Where you saw it (optional)" value={person.url} onChange={(e) => setPerson({ ...person, url: e.target.value })} />
                <button className="btn small">Add</button><button type="button" className="btn ghost small" onClick={() => setPerson(null)}>Cancel</button>
              </form>
            : <button type="button" className="btn ghost small" onClick={() => setPerson({ name: '', role: '', url: '' })}>Add a person you know</button>}
        </details>
        <details><summary className="small"><b>Facts found</b> ({(a.facts || []).length}), each with its source</summary>
          <ul className="disc-why small">{(a.facts || []).map((f, i) => <li key={i}>{f.fact}{f.quote ? <> · “{f.quote}”</> : null} · <a href={f.url} target="_blank" rel="noreferrer noopener">source</a></li>)}</ul>
        </details>
        <details><summary className="small"><b>Why {a.score}?</b></summary><ul className="disc-why small">{(a.breakdown || []).map((x) => <li key={x.part}>{x.part}: {x.points}/{x.of} · {x.why}</li>)}</ul>
          <form className="fm-actions" onSubmit={(e) => { e.preventDefault(); rpc('adjust_account_score', { p_id: a.id, p_adjust: Number(adj.n), p_note: adj.note }, 'Score adjusted and noted.') }}>
            <input className="input" type="number" min="-30" max="30" style={{ width: 80 }} value={adj.n} onChange={(e) => setAdj({ ...adj, n: e.target.value })} aria-label="Adjust by" />
            <input className="input" style={{ flex: 1, minWidth: 160 }} required value={adj.note} onChange={(e) => setAdj({ ...adj, note: e.target.value })} placeholder="Why (kept in the history)" />
            <button className="btn small">Adjust</button>
          </form>
        </details>
        {mayContact && (
          <div className="stack">
            <label className="small"><b>First message</b> (facts only; edit freely)<textarea className="input" rows={7} value={draft} onChange={(e) => setDraft(e.target.value)} /></label>
            <div className="fm-actions">
              {draft !== a.draft && <button type="button" className="btn small" onClick={() => rpc('save_account_draft', { p_id: a.id, p_draft: draft }, 'Message saved.')}>Save message</button>}
              {['discovered', 'researched', 'approved', 'channel_verified', 'message_ready'].includes(a.stage) && (canApprove
                ? <button type="button" className="btn primary small" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'outreach_approved' }, 'Approved. Now send it: email from here, or WhatsApp / call yourself.')}>Approve message</button>
                : <span className="small muted">Edit the message until it's right. The founder approves it before it's sent.</span>)}
              {['outreach_approved', 'sent', 'follow_up'].includes(a.stage) && a.email && <button type="button" className="btn primary small" onClick={() => rpc('email_account', { p_id: a.id }, `Queued to ${a.email}. A follow-up reminder is set.`)}>Email it to {a.email}</button>}
              {['outreach_approved', 'sent', 'follow_up'].includes(a.stage) && phoneOk && draft === a.draft && <a className="btn small" href={`https://wa.me/${waNumber(a.phone)}?text=${encodeURIComponent(a.draft || '')}`} target="_blank" rel="noreferrer">Open WhatsApp</a>}
              {a.stage === 'outreach_approved' && <button type="button" className="btn small" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'sent' }, 'Marked as sent. Follow-up reminder set.')}>I sent it</button>}
              {['sent', 'follow_up'].includes(a.stage) && a.follow_up_on && <button type="button" className="btn small" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'follow_up' }, 'Follow-up recorded.')}>I followed up</button>}
              <button type="button" className="btn small" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'replied' }, 'Replied: now an office lead in Customer Finder.')}>They replied</button>
            </div>
          </div>
        )}
        <div className="fm-actions">
          {['replied', 'meeting'].includes(a.stage) && <button type="button" className="btn small" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: a.stage === 'replied' ? 'meeting' : 'proposal' }, 'Updated.')}>{a.stage === 'replied' ? 'Meeting arranged' : 'Proposal sent'}</button>}
          {['replied', 'meeting', 'proposal'].includes(a.stage) && <button type="button" className="btn primary small" onClick={() => { const n = window.prompt('What did they sign up for? (e.g. 12 lunches a day)'); if (n !== null) rpc('set_account_stage', { p_id: a.id, p_stage: 'won', p_note: n }, 'Won!') }}>Won</button>}
          {mayContact && <button type="button" className="btn ghost small" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'lost' }, 'Marked lost.')}>Lost</button>}
          {mayContact && <button type="button" className="btn ghost small" onClick={() => rpc('set_account_stage', { p_id: a.id, p_stage: 'disqualified' }, 'Marked not a fit.')}>Not a fit</button>}
          {!a.opted_out && <button type="button" className="btn ghost small" onClick={() => { if (window.confirm('They asked not to be contacted? Nothing will go to them again.')) rpc('set_account_stage', { p_id: a.id, p_stage: 'opted_out' }, 'Done: no more contact.') }}>Asked not to be contacted</button>}
          <button type="button" className="btn ghost small" onClick={onClose}>Close</button>
        </div>
        {acts.length > 0 && <details><summary className="small">History ({acts.length})</summary><ul className="disc-why small">{acts.map((x) => <li key={x.id}>{datetime(x.created_at)} · {x.kind}{x.detail ? `: ${x.detail}` : ''}</li>)}</ul></details>}
        {profile && <p className="tiny muted">Profile: {profile.name}</p>}
      </div>
    </div>
  )
}
