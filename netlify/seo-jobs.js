// The SEO and backlink jobs themselves (run by the schedule, or "Run now").
import { rest, note } from './discovery-core.js'
import { auditPage, sitemapUrls, todaysUrls, gscSync, gscCredentials, findProspects, PROSPECT_QUERIES, checkBacklink } from './seo-core.js'
import { metaConfig, metaSync } from './meta-core.js'
import { writeFix } from './seo-fix.js'

const SITE = 'https://zamarket.shop'
// Only the suggestion job is quick database work; everything that loads pages
// or calls Google or OpenAI goes to the background worker.
export const INLINE = new Set(['seo_suggest'])
const getJson = async (base, service, path) => {
  const r = await fetch(`${base}/rest/v1/${path}`, { headers: { apikey: service, authorization: `Bearer ${service}` }, signal: AbortSignal.timeout(8000) }).catch(() => null)
  return r?.ok ? r.json() : []
}
export function nextProspectQuery(recent, now = Date.now()) {
  const last = new Map()
  for (const r of recent || []) if (r.query && !last.has(r.query)) last.set(r.query, Date.parse(r.started_at))
  const fresh = PROSPECT_QUERIES.find((q) => !last.has(q) || now - last.get(q) > 14 * 864e5)
  return fresh || [...PROSPECT_QUERIES].sort((a, b) => (last.get(a) || 0) - (last.get(b) || 0))[0]
}

export async function runSeoJob({ base, service, key }) {
  const done = (ok, result, error) => rest(base, service, 'rpc/job_done', { p_key: key, p_ok: ok, p_result: result || null, p_error: error || null }).then(() => ({ ok, ...(result || {}), error }))
  try {
    if (key === 'seo_audit') {
      // pages with open problems first (so a fix clears on the next check), then today's share of the sitemap
      const open = [...new Set((await getJson(base, service, 'seo_issues?status=eq.open&select=url&order=last_seen.asc&limit=200')).map((x) => x.url))].slice(0, 30)
      const urls = [...new Set([...open, ...todaysUrls(await sitemapUrls())])].slice(0, 50)
      const pages = []
      for (let i = 0; i < urls.length; i += 5) pages.push(...await Promise.all(urls.slice(i, i + 5).map(auditPage)))
      return done(true, { ...(await rest(base, service, 'rpc/seo_save_audit', { p_pages: pages })), status: pages.some((x) => x.status === 0) ? 'partial' : 'ok' })
    }
    if (key === 'seo_new_pages') {
      // listings published since the last check, fetched the way Google sees them
      const urls = await rest(base, service, 'rpc/seo_queue_take', { p_limit: 15 })
      if (!urls?.length) return done(true, { pages: 0, status: 'no_results' })
      const pages = []
      for (let i = 0; i < urls.length; i += 5) pages.push(...await Promise.all(urls.slice(i, i + 5).map(auditPage)))
      const saved = await rest(base, service, 'rpc/seo_save_audit', { p_pages: pages })
      await rest(base, service, 'rpc/seo_queue_done', { p_urls: urls })
      return done(true, { ...saved, status: 'ok' })
    }
    if (key === 'seo_fix') {
      // suggestions for the page problems words can fix; nothing changes until you approve
      if (!process.env.OPENAI_API_KEY) return done(false, { status: 'failed' }, 'OPENAI_API_KEY not set')
      const targets = await rest(base, service, 'rpc/seo_fix_targets', { p_limit: 8 })
      if (!targets?.length) return done(true, { written: 0, status: 'no_results' })
      const fixes = []; const skipped = []; let failed = 0
      for (const t of targets) {
        const r = await writeFix(process.env.OPENAI_API_KEY, t, 45000)
        if (r.fix) fixes.push(r.fix)
        else if (r.error) failed += 1
        else skipped.push(`${t.url.replace('https://zamarket.shop', '') || '/'}: ${r.skip}`)
      }
      const saved = fixes.length ? await rest(base, service, 'rpc/seo_fix_save', { p_fixes: fixes }) : { saved: 0 }
      return done(true, { written: saved.saved || 0, checked: targets.length, skipped: skipped.slice(0, 8), failed, status: saved.saved ? (failed ? 'partial' : 'ok') : 'no_results' })
    }
    if (key === 'seo_suggest') {
      const a = await rest(base, service, 'rpc/seo_suggest', {})
      const b = await rest(base, service, 'rpc/seo_refresh_keywords', {})
      return done(true, { ...a, ...b, status: 'ok' })
    }
    if (key === 'gsc_sync') {
      if (!gscCredentials()) {
        await rest(base, service, 'rpc/set_source_state', { p_key: 'search_console', p_state: 'needs_credentials' }).catch(() => null)
        return done(true, { skipped: 'Search Console not connected yet', status: 'skipped' })
      }
      await rest(base, service, 'rpc/set_source_state', { p_key: 'search_console', p_state: 'ready' }).catch(() => null)
      const live = await rest(base, service, 'rpc/landing_pages_live', {}).catch(() => [])
      const inspect = [`${SITE}/`, `${SITE}/motors`, `${SITE}/find/car`, ...(live || []).map((l) => `${SITE}/${l.kind === 'cars' ? 'cars' : 'buy'}/${l.slug}`)]
      const g = await gscSync({ inspect })
      if (g.error) return done(false, { status: 'failed' }, g.error)
      const saved = await rest(base, service, 'rpc/seo_save_gsc', { p_rows: g.rows, p_index: g.index })
      const tot = await rest(base, service, 'rpc/seo_save_gsc_totals', { p_rows: g.totals || [] })
      // connected and synced, but Google has nothing yet (new sites take days) is not a failure, and not "ok" either
      return done(true, { ...saved, ...tot, status: (g.totals || []).length || g.rows.length ? 'ok' : 'no_data', site: g.site })
    }
    if (key === 'meta_sync') {
      // our own Facebook Page, Instagram and Meta ads (official API); waits quietly until connected
      const cfg = metaConfig()
      if (!cfg) {
        await rest(base, service, 'rpc/set_source_state', { p_key: 'meta', p_state: 'needs_credentials' }).catch(() => null)
        return done(true, { skipped: 'Facebook/Instagram not connected yet (META_ACCESS_TOKEN)', status: 'skipped' })
      }
      const m = await metaSync(cfg)
      const saved = await rest(base, service, 'rpc/social_save', { p: m })
      if (m.error) return done(false, { ...saved, parts: m.parts, status: 'failed' }, m.error)
      await rest(base, service, 'rpc/set_source_state', { p_key: 'meta', p_state: 'ready' }).catch(() => null)
      const partial = Object.values(m.parts).some((v) => !String(v).startsWith('ok') && !/^Not connected|^No Instagram/.test(String(v)))
      return done(true, { ...saved, parts: m.parts, status: partial ? 'partial' : 'ok' })
    }
    if (key === 'backlink_check') {
      const r = await fetch(`${base}/rest/v1/backlinks?select=id,referring_page&order=last_checked.asc.nullsfirst&limit=20`, { headers: { apikey: service, authorization: `Bearer ${service}` } })
      const list = r.ok ? await r.json() : []
      const rows = await Promise.all(list.map(checkBacklink))
      return done(true, { ...(await rest(base, service, 'rpc/backlink_checked', { p_rows: rows })), status: rows.length ? 'ok' : 'no_results' })
    }
    if (key === 'backlink_search') {
      if (!process.env.OPENAI_API_KEY) return done(false, { status: 'failed' }, 'OPENAI_API_KEY not set')
      // the next phrase not tried in the last 14 days (never the same one again and again)
      const recent = await getJson(base, service, `discovery_runs?source=eq.backlink_search&select=query,started_at&order=started_at.desc&limit=40`)
      const q = nextProspectQuery(recent)
      const claim = await rest(base, service, 'rpc/backlink_claim', { p_query: q, p_trigger: 'schedule' })
      if (!claim?.ok) return done(true, { skipped: claim?.why, status: 'skipped' })
      const known = (await getJson(base, service, 'backlink_prospects?select=domain&limit=200')).map((x) => x.domain)
      const f = await findProspects(process.env.OPENAI_API_KEY, q, 100000, known)
      const saved = await rest(base, service, 'rpc/backlink_save', { p_run: claim.run, p_items: f.sites, p_cost: Number((f.cost || 0).toFixed(4)), p_error: f.error || null })
      await note(base, service, claim.run, f.diag?.outcome || (f.error ? 'provider_error' : 'ok'), f.diag || {}, f.diag?.has_usage ? 'usage' : 'reserved')
      const status = f.error ? 'failed' : (saved?.new || 0) > 0 ? 'ok' : 'no_results'
      return f.error && !saved?.new ? done(false, { ...saved, status, outcome: f.diag?.outcome }, f.error) : done(true, { query: q, ...saved, status, outcome: f.diag?.outcome })
    }
    return done(false, null, `Unknown job ${key}`)
  } catch (e) { return done(false, { status: /timeout|abort/i.test(String(e?.message)) ? 'timeout' : 'failed' }, String(e.message || e).slice(0, 300)) }
}
