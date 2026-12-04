import { useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { datetime } from '../../lib/format'
import { Loading, Empty, useToast } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import '../../seo-fix.css'

// SEO and backlinks: bringing in people who search.
//   Overview      people who came from search engines (visits, enquiries, orders), Google's numbers when connected, the jobs
//   Pages         landing pages built on real stock: suggested, then reviewed and published by you
//   Keywords      Google's real numbers (Search Console) and suggestions from stock and buyer requests, clearly labelled
//   Page check    problems on our own pages, found daily, until fixed
//   Backlinks     sites that could fairly link to us (checked), proposals to approve, links won and checked weekly
//   Content ideas topics worth writing (from Google's data and buyer demand), each with a brief for the AI writer
//   Links         how well the marketplace links to itself, and where pages are missing
const KIND = { answer: 'Answer a question', guide: 'Guide', buyer_guide: "Buyer's guide", comparison: 'Comparison' }
const SOURCE = { search_console: 'Google', demand: 'Buyer requests', discovery: 'Found on the web', stock: 'Our stock' }
const JOBS = { seo_new_pages: 'Check new listings', seo_audit: 'Check our pages', seo_fix: 'Write fixes', seo_suggest: 'Suggest pages and keywords', gsc_sync: 'Search Console', backlink_check: 'Check our backlinks', backlink_search: 'Find backlink opportunities' }
const SEV = { high: 'disc-high', medium: 'disc-qual', low: 'disc-low' }
// Problems words can fix (the AI drafts, you approve) and problems that need a code change.
const WORD_FIX = new Set(['no_title', 'short_title', 'long_title', 'no_description', 'short_description', 'thin'])
const CODE_FIX = { no_canonical: 1, canonical_elsewhere: 1, no_structured_data: 1, broken_structured_data: 1, no_h1: 1, no_internal_links: 1, http_error: 1, unreachable: 1, redirect: 1 }
// Pages whose words the AI can rewrite: listings, articles and landing pages.
const RESERVED = new Set(['p', 'search', 'sellers', 'store', 'cart', 'checkout', 'order', 'apply', 'affiliates', 'grow', 'blog', 'admin', 'categories', 'about', 'how-it-works', 'protection', 'giveaways', 'motors', 'lunch', 'find', 'cars', 'buy', 'free', 'invite', 'saved', 'account', 'login'])
const aiPage = (url) => {
  const parts = String(url).replace(/^https?:\/\/[^/]+/, '').split('/').filter(Boolean)
  return parts.length === 2 && (['p', 'blog', 'cars', 'buy'].includes(parts[0]) || !RESERVED.has(parts[0]))
}
const fixKind = (i) => (WORD_FIX.has(i.kind) && aiPage(i.url) && !(i.kind === 'thin' && i.url.includes('/blog/')) ? 'ai' : CODE_FIX[i.kind] || WORD_FIX.has(i.kind) ? 'dev' : '')
const INTENT = { transactional: 'Ready to buy', commercial: 'Comparing', informational: 'Learning', navigational: 'Looking for us' }

async function runJob(key) {
  const { data } = await supabase.auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Please sign in again.')
  const r = await fetch('/api/discover', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ action: 'job', key }) }).catch(() => null)
  const out = r ? await r.json().catch(() => null) : null
  if (!r || !out) throw new Error('Could not reach the server.')
  if (!r.ok) throw new Error(out.error || 'It did not work.')
  if (!out.queued) return out.result
  // handed to the background worker: follow the job until it finishes (up to about 4 minutes)
  for (let i = 0; i < 60; i++) {
    await new Promise((res) => setTimeout(res, 4000))
    const { data: j } = await supabase.from('automation_jobs').select('running_until,last_status,last_error,last_result').eq('key', key).maybeSingle()
    if (j && !j.running_until) return { ...(j.last_result || {}), status: j.last_status, error: ['failed', 'timeout'].includes(j.last_status) ? j.last_error || 'failed' : null }
  }
  return { status: 'running' }
}
export const JOB_STATUS = { ok: 'Done', partial: 'Partly done', no_results: 'Ran: nothing new', no_data: 'Ran: Google has no data yet', skipped: 'Skipped', failed: 'Failed', timeout: 'Timed out', running: 'Running' }

export default function SeoEngine() {
  const toast = useToast()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const [tab, setTab] = useState(params.get('tab') || 'overview')
  const [busy, setBusy] = useState('')
  const [edit, setEdit] = useState(null)
  const [linkUrl, setLinkUrl] = useState('')
  const { role } = useAuth()
  const canApprove = role === 'founder' || role === 'ops'
  const [fixEdit, setFixEdit] = useState({})
  const { data, error, loading, reload } = useData(async () => {
    const [ov, pages, kw, iss, pros, links, gscSrc, ideas, linkRep, fixes] = await Promise.all([
      supabase.rpc('seo_overview', { p_days: 28 }),
      supabase.from('seo_landing_pages').select('*').order('status').order('demand', { ascending: false }),
      supabase.from('keyword_opportunities').select('*').neq('status', 'ignored').order('impressions', { ascending: false, nullsFirst: false }).order('category').limit(300),
      supabase.from('seo_issues').select('*').eq('status', 'open').order('severity').order('last_seen', { ascending: false }).limit(200),
      supabase.from('backlink_prospects').select('*').order('score', { ascending: false }).limit(200),
      supabase.rpc('backlinks_with_visits'),
      supabase.from('discovery_sources').select('*').eq('key', 'search_console').maybeSingle(),
      supabase.from('content_opportunities').select('*').in('status', ['new', 'planned']).order('score', { ascending: false }).limit(100),
      supabase.rpc('seo_links_report'),
      supabase.from('seo_fixes').select('*').eq('status', 'pending').order('created_at').limit(100),
    ])
    for (const x of [ov, pages, kw, iss, pros, links]) if (x.error) throw new Error(/does not exist|schema cache/i.test(x.error.message) ? 'Run SQL 49 in Supabase to switch SEO and backlinks on.' : x.error.message)
    return { ov: ov.data || {}, pages: pages.data || [], kw: kw.data || [], issues: iss.data || [], pros: pros.data || [], links: links.data || [], gsc: gscSrc.data, ideas: ideas.error ? [] : ideas.data || [], linkRep: linkRep.error ? null : linkRep.data, fixes: fixes.error ? null : fixes.data || [] }
  }, [])
  const issuesByUrl = useMemo(() => {
    const m = new Map(); for (const i of data?.issues || []) m.set(i.url, [...(m.get(i.url) || []), i]); return [...m.entries()]
  }, [data])

  if (loading && !data) return <Loading />
  if (error) return <div className="card" role="alert"><strong>SEO could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>

  const rpc = async (fn, args, ok) => { const { error: e } = await supabase.rpc(fn, args); if (e) { toast(e.message, true); return false } if (ok) toast(ok); reload(); return true }
  const go = async (key) => {
    setBusy(key)
    try {
      const r = await runJob(key)
      toast(r?.error ? `${JOBS[key]}: ${r.error}` : r?.status === 'running' ? `${JOBS[key]}: still running on the server.` : `${JOBS[key]}: ${(JOB_STATUS[r?.status] || 'done').toLowerCase()}${r?.skipped ? ` (${r.skipped})` : ''}.`, !!r?.error)
    } catch (e) { toast(e.message, true) }
    setBusy(''); reload()
  }
  // The introduction is written for you from the listings on the page (plain facts); you check it and publish.
  const openPage = async (p) => {
    if (String(p.intro || '').trim().length >= 120) return setEdit({ ...p })
    const { data: draft } = await supabase.rpc('landing_intro_draft', { p_id: p.id })
    setEdit({ ...p, intro: draft || p.intro || '', drafted: !!draft })
  }
  const savePage = async (publish) => {
    if (await rpc('save_landing_page', { payload: { id: edit.id, title: edit.title, h1: edit.h1, description: edit.description, intro: edit.intro, faq: edit.faq, status: publish ? 'published' : null } }, publish ? 'Published. It joins the sitemap and the Motors page links.' : 'Saved.')) setEdit(null)
  }
  const o = data.ov.organic || {}
  const gscOn = data.gsc?.state === 'ready'

  return (
    <div className="stack disc">
      <div className="wanted-stats">
        <div><b>{o.visits ?? 0}</b><span>visits from search, 28 days{data.ov.all_visits ? ` (of ${data.ov.all_visits})` : ''}</span></div>
        <div><b>{o.enquiries ?? 0}</b><span>enquiries from search</span></div>
        <div><b>{o.orders ?? 0}</b><span>orders traced to search{o.paid != null ? ` (${o.paid} paid)` : ''}</span></div>
      </div>
      <div className="sr-kinds" role="tablist">
        {[['overview', 'Overview'], ['pages', `Pages${data.pages.filter((p) => p.status === 'suggested').length ? ` (${data.pages.filter((p) => p.status === 'suggested').length} new)` : ''}`], ['keywords', 'Keywords'], ['check', `Page check${data.fixes?.length ? ` (${data.fixes.length} to approve)` : data.issues.length ? ` (${data.issues.length})` : ''}`], ['content', `Content ideas${data.ideas.filter((x) => x.status === 'new').length ? ` (${data.ideas.filter((x) => x.status === 'new').length})` : ''}`], ['internal', 'Internal links'], ['links', 'Backlinks']].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'overview' && (
        <div className="stack">
          <div className="card stack">
            <h3 style={{ margin: 0 }}>Google Search Console</h3>
            {gscOn ? (() => {
              const g = data.ov.gsc || {}
              return (<>
                <p className="small">Connected ({g.sync_result?.site || 'sc-domain:zamarket.shop'}). Last sync: <b>{JOB_STATUS[g.sync_status] || 'not run yet'}</b>{g.sync_at ? ` (${datetime(g.sync_at)})` : ''}{g.sync_error ? ` · ${g.sync_error}` : ''}.</p>
                {g.days > 0
                  ? <p className="small">Google's totals, as Search Console's own chart shows them: <b>{g.impressions ?? 0}</b> times shown, <b>{g.clicks ?? 0}</b> clicks over {g.days} days, up to {g.last_day}. {g.query_rows} rows by search phrase (Google leaves rare phrases out of those, so they add up to less).</p>
                  : <p className="small">{g.sync_status === 'ok' || g.sync_status === 'no_data' ? 'Synced, but Google has no search data for the site yet (new sites take days to weeks).' : 'No Google numbers stored yet.'}</p>}
              </>)
            })()
              : <p className="small">Not connected yet, so Google's own numbers (searches you show for, clicks, positions, which pages are indexed) are not here. Everything else works without it. To connect: see the activation guide (a Google service account added as a user on zamarket.shop in Search Console).</p>}
          </div>
          <div className="card stack">
            <h3 style={{ margin: 0 }}>Automatic jobs</h3>
            {(data.ov.jobs || []).map((j) => (
              <div key={j.key} className="wanted-top small">
                <span><b>{JOBS[j.key] || j.name}</b> <span className={`disc-pri ${['failed', 'timeout'].includes(j.last_status) ? 'disc-low' : 'disc-high'}`}>{JOB_STATUS[j.last_status] || 'Not run yet'}</span><br /><span className="muted">{j.last_attempt_at ? `last tried ${datetime(j.last_attempt_at)}` : 'not tried yet'}{j.last_ok_at ? ` · last worked ${datetime(j.last_ok_at)}` : ''}{j.last_error ? ` · problem: ${j.last_error}` : ''} · next {datetime(j.next_run_at)}</span></span>
                <button type="button" className="btn small" disabled={!!busy} onClick={() => go(j.key)}>{busy === j.key ? 'Running…' : 'Run now'}</button>
              </div>
            ))}
          </div>
          {(data.ov.referrals || []).length > 0 && (
            <div className="card stack"><h3 style={{ margin: 0 }}>Sites sending visitors (28 days)</h3>
              {(data.ov.referrals || []).map((r) => <p key={r.site} className="small" style={{ margin: 0 }}>{r.site}: {r.visits}</p>)}</div>
          )}
        </div>
      )}

      {tab === 'pages' && (data.pages.length === 0
        ? <Empty title="No page suggestions yet">Pages are suggested when at least two live listings share a make, model, body type or price band (four for a product department). Press Run now on “Suggest pages and keywords”.</Empty>
        : <div className="wanted-list">{data.pages.map((p) => (
          <div key={p.id} className="wanted-card">
            <div className="wanted-top"><b>{p.h1}</b><span className={`disc-pri ${p.status === 'published' ? 'disc-high' : p.status === 'suggested' ? 'disc-prom' : 'disc-low'}`}>{{ suggested: 'Suggested', published: 'Live', paused: 'Paused', rejected: 'Not wanted' }[p.status]}</span></div>
            <p className="small muted">/{p.kind === 'cars' ? 'cars' : 'buy'}/{p.slug} · {p.why}{p.demand ? ' · buyers are asking' : ''}</p>
            {(data.fixes || []).some((f) => f.target_id === p.id) && <p className="small"><span className="sf-tag ai">AI draft waiting</span> <button type="button" className="btn ghost small" onClick={() => setTab('check')}>Review the introduction</button></p>}
            <div className="fm-actions">
              <button type="button" className="btn small primary" onClick={() => openPage(p)}>{p.status === 'published' ? 'Edit' : 'Review and publish'}</button>
              {p.status === 'published' && <Link className="btn small" to={`/${p.kind === 'cars' ? 'cars' : 'buy'}/${p.slug}`} target="_blank">Open</Link>}
              {p.status === 'published' && <button type="button" className="btn ghost small" onClick={() => rpc('save_landing_page', { payload: { id: p.id, status: 'paused' } }, 'Paused: out of the sitemap.')}>Pause</button>}
              {p.status === 'suggested' && <button type="button" className="btn ghost small" onClick={() => rpc('save_landing_page', { payload: { id: p.id, status: 'rejected' } }, 'Removed.')}>Not wanted</button>}
            </div>
          </div>))}</div>)}

      {tab === 'keywords' && (data.kw.length === 0
        ? <Empty title="No keywords yet">They come from your live stock and buyer requests, and from Google once Search Console is connected.</Empty>
        : <div className="card stack">
          <p className="small muted"><b>Measured by Google</b>: real searches for the last 28 days, with numbers. <b>Suggested from stock</b> and <b>Buyer requests</b>: phrases we expect people to use, from what we sell and what buyers asked us for. No search volume is claimed for them.</p>
          <div className="disc-scroll"><table className="table"><thead><tr><th>Phrase</th><th>Where it comes from</th><th>Department</th><th>Intent</th><th>Shown</th><th>Clicks</th><th>Position</th><th>What to do</th><th /></tr></thead><tbody>
            {data.kw.map((k) => <tr key={k.id}><td>{k.phrase}</td><td>{{ search_console: 'Measured by Google', stock: 'Suggested from stock', demand: 'Buyer requests' }[k.source]}</td><td>{k.category || '—'}</td><td>{INTENT[k.intent] || '—'}</td>
              <td>{k.impressions ?? '—'}</td><td>{k.clicks ?? '—'}</td><td>{k.position ?? '—'}</td><td className="small">{k.action || '—'}</td>
              <td><button type="button" className="btn ghost small" onClick={() => rpc('set_keyword', { p_id: k.id, p_status: 'ignored' }, 'Hidden.')}>Hide</button></td></tr>)}
          </tbody></table></div>
        </div>)}

      {tab === 'check' && <div className="stack">
        <div className="card sf-head">
          <div>
            <b>Fixes written by AI, approved by you</b>
            <p className="small muted">Every day the AI drafts fixes for the problems words can solve: titles, descriptions, pages with too few words, and introductions for new landing pages. It uses only what we already know about the page. Any number, contact detail or claim that is not in our facts is thrown out before you see it. Nothing changes on the site until you approve.</p>
          </div>
          <div className="fm-actions">
            <button type="button" className="btn small" disabled={busy === 'seo_fix'} onClick={() => go('seo_fix')}>{busy === 'seo_fix' ? 'Writing…' : 'Write fixes now'}</button>
            {canApprove && (data.fixes || []).length > 1 && <button type="button" className="btn small primary" onClick={async () => {
              if (!window.confirm(`Approve all ${data.fixes.length} fixes as written? Each page changes straight away.`)) return
              let n = 0; for (const f of data.fixes) { const { error: e } = await supabase.rpc('decide_seo_fix', { p_id: f.id, p_approve: true, p_changes: null, p_publish: false }); if (!e) n += 1 }
              toast(`${n} fixes applied. Each page is checked again within the hour.`); reload()
            }}>Approve all ({data.fixes.length})</button>}
          </div>
        </div>
        {data.fixes === null && <div className="card small muted">Run SQL 63 in Supabase to switch on AI fixes.</div>}
        {(data.fixes || []).map((f) => {
          const ed = fixEdit[f.id]
          const isLanding = f.target_type === 'landing'
          const decide = async (approve, publish = false) => {
            const changes = ed ? Object.fromEntries(Object.entries(ed)) : null
            const { error: e } = await supabase.rpc('decide_seo_fix', { p_id: f.id, p_approve: approve, p_changes: changes, p_publish: publish })
            if (e) return toast(e.message, true)
            toast(approve ? (publish ? 'Applied and published.' : 'Applied. The page is checked again within the hour.') : 'Rejected. The AI will not suggest this page again for 30 days.')
            setFixEdit((x) => { const y = { ...x }; delete y[f.id]; return y }); reload()
          }
          return (
            <article key={f.id} className="sf-card">
              <div className="sf-top">
                <a href={f.url} target="_blank" rel="noreferrer" className="sf-url">{f.url.replace('https://zamarket.shop', '') || '/'}</a>
                <span className="sf-type">{{ product: 'Product page', post: 'Article', landing: 'Landing page' }[f.target_type]}</span>
              </div>
              {f.why && <p className="sf-why">{f.why}</p>}
              {Object.entries(f.changes || {}).map(([field, c]) => (
                <div key={field} className="sf-change">
                  <span className="sf-label">{c.label}</span>
                  <div className="sf-ba">
                    <div className="sf-before"><small>Now</small><p>{c.before || <i>Nothing</i>}</p></div>
                    <div className="sf-after"><small>Suggested</small>
                      {ed ? <textarea className="input" rows={field === 'description' || field === 'intro' ? 6 : 2} value={ed[field] ?? c.after} onChange={(e) => setFixEdit((x) => ({ ...x, [f.id]: { ...x[f.id], [field]: e.target.value } }))} />
                        : <p>{c.after}</p>}
                    </div>
                  </div>
                </div>
              ))}
              {canApprove
                ? <div className="fm-actions">
                    <button type="button" className="btn small primary" onClick={() => decide(true)}>{ed ? 'Save my version' : 'Approve'}</button>
                    {isLanding && <button type="button" className="btn small" onClick={() => decide(true, true)}>Approve and publish page</button>}
                    {!ed && <button type="button" className="btn small" onClick={() => setFixEdit((x) => ({ ...x, [f.id]: {} }))}>Edit first</button>}
                    {ed && <button type="button" className="btn small ghost" onClick={() => setFixEdit((x) => { const y = { ...x }; delete y[f.id]; return y })}>Cancel edit</button>}
                    <button type="button" className="btn small ghost" onClick={() => decide(false)}>Reject</button>
                  </div>
                : <p className="tiny muted">The founder approves page changes.</p>}
            </article>
          )
        })}
        {issuesByUrl.length === 0
          ? <Empty title="No open problems">The daily check reads our pages the way a search engine does (title, description, canonical, structured data, content) and lists problems here until they are fixed.</Empty>
          : <div className="card stack">
              <div className="wanted-top"><b>All open problems</b>
                <span className="fm-actions">
                <button type="button" className="btn small" disabled={busy === 'seo_audit'} onClick={() => go('seo_audit')}>{busy === 'seo_audit' ? 'Checking…' : 'Check again now'}</button>
                {(data.issues || []).some((i) => fixKind(i) === 'dev') && <button type="button" className="btn small" onClick={async () => {
                  const rows = data.issues.filter((i) => fixKind(i) === 'dev').map((i) => `${i.url.replace('https://zamarket.shop', '') || '/'} · ${i.kind} · ${i.severity} · ${i.detail}`)
                  const text = `ZaMarket page check: ${rows.length} problems that need a code fix\n${rows.join('\n')}`
                  try { await navigator.clipboard.writeText(text); toast(`Copied ${rows.length} problems. Paste them to your developer (or Claude).`) } catch { window.prompt('Copy this list:', text) }
                }}>Copy the developer list</button>}
                </span>
              </div>
              <p className="tiny muted">A problem stays listed until the page is checked again. After a fix, press Check again now (about a minute): pages with open problems are checked first.</p>
              {(data.issues || []).some((i) => fixKind(i) === 'dev') && <p className="small muted"><span className="sf-tag dev">Developer</span> needs a change in the site's code: tap Copy the developer list and send it to Claude.</p>}
              <div className="wanted-list">{issuesByUrl.map(([url, list]) => (
                <div key={url} className="wanted-card">
                  <b className="small"><a href={url} target="_blank" rel="noreferrer">{url.replace('https://zamarket.shop', '') || '/'}</a></b>
                  {list.map((i) => <p key={i.id} className="small" style={{ margin: 0 }}><span className={`disc-pri ${SEV[i.severity]}`}>{i.severity}</span> <span className={`sf-tag ${fixKind(i)}`}>{fixKind(i) === 'ai' ? ((data.fixes || []).some((f) => f.url === url) ? 'AI fix waiting' : 'AI fix') : fixKind(i) === 'dev' ? 'Developer' : 'Check'}</span> {i.detail} <span className="muted">· since {datetime(i.first_seen)}</span></p>)}
                </div>))}</div>
            </div>}
      </div>}

      {tab === 'content' && (
        <div className="stack">
          <div className="fm-actions">
            <button type="button" className="btn small" disabled={!!busy} onClick={async () => { setBusy('content'); const { error: e } = await supabase.rpc('content_discover_now'); setBusy(''); if (e) toast(e.message, true); else { toast('Looked again.'); reload() } }}>{busy === 'content' ? 'Looking…' : 'Look again now'}</button>
          </div>
          {data.ideas.length === 0
            ? <Empty title="No content ideas yet">Ideas come from questions Google shows us for without a page that answers them (once Search Console is connected), from cars and products buyers ask for, from what people post on the web, and from makes we stock well. Checked once a day.</Empty>
            : <div className="wanted-list">{data.ideas.map((c) => (
              <div key={c.id} className="wanted-card">
                <div className="wanted-top"><b>{c.brief?.title_options?.[0] || c.topic}</b><span className={`disc-pri ${c.score >= 60 ? 'disc-high' : c.score >= 35 ? 'disc-prom' : 'disc-low'}`}>{c.score}</span></div>
                <p className="small muted">{KIND[c.kind]} · for “{c.keyword}” · {SOURCE[c.source]}{c.status === 'planned' ? ' · planned' : ''}</p>
                <p className="small">{c.why}</p>
                {c.brief && (
                  <details className="small"><summary>The brief</summary>
                    <div className="brief-list">
                      <div><b>Outline</b><ol>{(c.brief.outline || []).map((h) => <li key={h}>{h}</li>)}</ol></div>
                      {(c.brief.questions || []).length > 0 && <div><b>Questions people search</b><ul>{c.brief.questions.map((q) => <li key={q}>{q}</li>)}</ul></div>}
                      {(c.brief.secondary || []).length > 0 && <div><b>Related phrases</b> {c.brief.secondary.join(' · ')}</div>}
                      <div><b>Link to</b><ul>{(c.brief.internal_links || []).map((l) => <li key={l.url}><a href={l.url} target="_blank" rel="noreferrer">{l.anchor}</a></li>)}</ul></div>
                      <div><b>Our stock</b> {Number(c.brief.our_stock?.live_listings) > 0 ? `${c.brief.our_stock.live_listings} live listings today` : 'none listed right now (no prices from us in the article)'}</div>
                      <div><b>Rules</b><ul>{(c.brief.rules || []).map((r) => <li key={r}>{r}</li>)}</ul></div>
                    </div>
                  </details>
                )}
                <div className="fm-actions">
                  <button type="button" className="btn small primary" onClick={() => { rpc('set_content_opportunity', { p_id: c.id, p_status: 'planned' }); navigate('/admin/marketing/blog', { state: { brief: { brief: c.brief, keyword: c.keyword, topic: c.topic } } }) }}>Write it</button>
                  <button type="button" className="btn ghost small" onClick={() => rpc('set_content_opportunity', { p_id: c.id, p_status: 'ignored' }, 'Hidden.')}>Not now</button>
                </div>
              </div>))}</div>}
          <p className="tiny muted">“Write it” opens a new article with the brief given to the AI writer. You review and publish; once an article for the phrase is published, the idea is marked written.</p>
        </div>
      )}

      {tab === 'internal' && (
        <div className="stack">
          {data.linkRep ? (
            <div className="card stack">
              <p className="small">Every product page now links to the landing pages it appears on, its department, its seller's shop and related listings, in the first HTML search engines read. Landing pages link to each other across cars and products, and articles link to the pages they talk about.</p>
              <p className="small"><b>{data.linkRep.on_landing_pages}</b> of <b>{data.linkRep.live_products}</b> live listings appear on at least one live landing page.{data.linkRep.no_department ? <> <b>{data.linkRep.no_department}</b> products have no department, so no department page can link to them: give them one.</> : null}</p>
              {(data.linkRep.departments_without_page || []).length > 0 && <p className="small">Departments with no landing page yet: {data.linkRep.departments_without_page.map((d) => `${d.department} (${d.live})`).join(', ')}. A page is suggested once four listings share a department.</p>}
              {(data.linkRep.makes_without_page || []).length > 0 && <p className="small">Car makes with no landing page yet: {data.linkRep.makes_without_page.map((d) => `${d.make} (${d.live})`).join(', ')}. A page is suggested once two listings share a make.</p>}
              <p className="tiny muted">Pages are only suggested when enough real listings back them; a page with too little on it would hurt, not help.</p>
            </div>
          ) : <Empty title="Not available">Run SQL 50 in Supabase.</Empty>}
        </div>
      )}

      {tab === 'links' && (
        <div className="stack">
          <form className="card stack sr-form" onSubmit={async (e) => { e.preventDefault(); if (await rpc('add_backlink', { p_page: linkUrl, p_prospect: null }, 'Recorded. The server checks the link is really on that page.')) setLinkUrl('') }}>
            <h3 style={{ margin: 0 }}>A site linked to us?</h3>
            <div className="fm-actions"><input className="input" style={{ flex: 1, minWidth: 200 }} type="url" required value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://… (the page with the link)" /><button className="btn small primary">Add</button></div>
          </form>
          {data.links.length > 0 && (
            <div className="card stack"><h3 style={{ margin: 0 }}>Our backlinks</h3>
              {data.links.map((l) => <p key={l.id} className="small" style={{ margin: 0 }}><b>{l.referring_domain}</b> · {{ unchecked: 'not checked yet', active: `live${l.rel && l.rel !== 'follow' ? ` (${l.rel})` : ''}`, lost: 'link gone', unreachable: 'page not loading' }[l.status]}{l.anchor ? ` · “${l.anchor}”` : ''} · {l.visits_90d} visits in 90 days{l.last_checked ? ` · checked ${datetime(l.last_checked)}` : ''}</p>)}
              <p className="tiny muted">Visits are counted from our own visitor records; Google does not share a full list of links.</p>
            </div>
          )}
          {data.pros.length === 0 ? <Empty title="No opportunities yet">Once a week the server looks for Zambian directories, blogs, publications and associations that could fairly list or mention us, and checks each site exists. Press Run now on “Find backlink opportunities” in Overview.</Empty>
            : data.pros.map((p) => (
              <div key={p.id} className="wanted-card">
                <div className="wanted-top"><b>{p.site_name || p.domain}</b><span className="small muted">{p.category} · {{ new: 'New', approved: 'Approved', contacted: 'Contacted', replied: 'Replied', won: 'Link won', declined: 'Declined', not_relevant: 'Not relevant' }[p.status]}</span></div>
                <p className="small">{p.evidence}{p.evidence_quote ? <> · “{p.evidence_quote}”</> : null} · <a href={p.url} target="_blank" rel="noreferrer noopener">open the site</a></p>
                <p className="small muted">{p.verification === 'verified' ? 'Checked: the site loads and shows these words' : 'Site loads (found by the search; the quoted words were not on the page)'} · How to get the link: {p.how_to || 'find a contact on their site'}{p.submit_url ? <> · <a href={p.submit_url} target="_blank" rel="noreferrer noopener">submission page</a></> : null}</p>
                <p className="small muted">Contact: {p.contact || 'none shown on the page (look for a contact page)'} · Propose: {p.resource}</p>
                {['new', 'approved'].includes(p.status) && <details className="small"><summary>Proposal (check it before sending)</summary><p className="disc-draft">{p.draft}</p></details>}
                <div className="fm-actions">
                  {p.status === 'new' && <button type="button" className="btn small primary" onClick={() => rpc('set_backlink_prospect', { p_id: p.id, p_status: 'approved' }, 'Approved. Send it from your email, then mark it contacted.')}>Approve</button>}
                  {p.status === 'approved' && <button type="button" className="btn small" onClick={() => { navigator.clipboard?.writeText(p.draft || ''); rpc('set_backlink_prospect', { p_id: p.id, p_status: 'contacted' }, 'Copied, and marked contacted. Reminder in 7 days.') }}>Copy and mark contacted</button>}
                  {['contacted', 'replied'].includes(p.status) && <button type="button" className="btn small" onClick={() => { const u = window.prompt('Paste the page where they linked to us'); if (u) rpc('add_backlink', { p_page: u, p_prospect: p.id }, 'Recorded. The server checks it.') }}>They linked to us</button>}
                  {!['won', 'declined', 'not_relevant'].includes(p.status) && <button type="button" className="btn ghost small" onClick={() => rpc('set_backlink_prospect', { p_id: p.id, p_status: 'not_relevant' }, 'Removed.')}>Not relevant</button>}
                </div>
              </div>))}
        </div>
      )}

      {edit && (
        <div className="modal-backdrop" onClick={() => setEdit(null)}>
          <form className="modal stack sr-form" role="dialog" aria-modal="true" aria-label="Landing page" onClick={(e) => e.stopPropagation()} onSubmit={(e) => e.preventDefault()}>
            <h3 style={{ margin: 0 }}>{edit.h1}</h3>
            <p className="small muted">/{edit.kind === 'cars' ? 'cars' : 'buy'}/{edit.slug} · {edit.why}</p>
            <label><span>Search title ({(edit.title || '').length}/70)</span><input className="input" maxLength={70} value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></label>
            <label><span>Heading</span><input className="input" maxLength={90} value={edit.h1} onChange={(e) => setEdit({ ...edit, h1: e.target.value })} /></label>
            <label><span>Search description ({(edit.description || '').length}/160)</span><textarea className="input" rows={2} maxLength={160} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></label>
            {edit.drafted && <p className="small sf-drafted">The introduction below was written for you from the listings on this page. Check it, change anything you like, then publish.</p>}
            <label><span>Introduction (at least two sentences; only what is true)</span><textarea className="input" rows={5} maxLength={1500} value={edit.intro || ''} onChange={(e) => setEdit({ ...edit, intro: e.target.value })} placeholder="What buyers should know about these cars, and how buying through ZaMarket works." /></label>
            <p className="small muted">The listings on the page are always the live ones; when too few are left, it leaves the sitemap by itself.</p>
            <div className="fm-actions">
              {edit.status !== 'published' && <button type="button" className="btn primary" onClick={() => savePage(true)}>Publish</button>}
              <button type="button" className="btn" onClick={() => savePage(false)}>Save</button>
              <button type="button" className="btn ghost" onClick={() => setEdit(null)}>Cancel</button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
