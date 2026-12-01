// The SEO and backlink jobs themselves (run by the schedule, or "Run now").
import { rest } from './discovery-core.js'
import { auditPage, sitemapUrls, todaysUrls, gscSync, gscCredentials, findProspects, PROSPECT_QUERIES, checkBacklink } from './seo-core.js'

const SITE = 'https://zamarket.shop'

export async function runSeoJob({ base, service, key }) {
  const done = (ok, result, error) => rest(base, service, 'rpc/job_done', { p_key: key, p_ok: ok, p_result: result || null, p_error: error || null }).then(() => ({ ok, ...(result || {}), error }))
  try {
    if (key === 'seo_audit') {
      const urls = todaysUrls(await sitemapUrls())
      const pages = []
      for (let i = 0; i < urls.length; i += 5) pages.push(...await Promise.all(urls.slice(i, i + 5).map(auditPage)))
      return done(true, await rest(base, service, 'rpc/seo_save_audit', { p_pages: pages }))
    }
    if (key === 'seo_new_pages') {
      // listings published since the last check, fetched the way Google sees them
      const urls = await rest(base, service, 'rpc/seo_queue_take', { p_limit: 15 })
      if (!urls?.length) return done(true, { pages: 0 })
      const pages = []
      for (let i = 0; i < urls.length; i += 5) pages.push(...await Promise.all(urls.slice(i, i + 5).map(auditPage)))
      const saved = await rest(base, service, 'rpc/seo_save_audit', { p_pages: pages })
      await rest(base, service, 'rpc/seo_queue_done', { p_urls: urls })
      return done(true, saved)
    }
    if (key === 'seo_suggest') {
      const a = await rest(base, service, 'rpc/seo_suggest', {})
      const b = await rest(base, service, 'rpc/seo_refresh_keywords', {})
      return done(true, { ...a, ...b })
    }
    if (key === 'gsc_sync') {
      if (!gscCredentials()) {
        await rest(base, service, 'rpc/set_source_state', { p_key: 'search_console', p_state: 'needs_credentials' }).catch(() => null)
        return done(true, { skipped: 'Search Console not connected yet' })
      }
      await rest(base, service, 'rpc/set_source_state', { p_key: 'search_console', p_state: 'ready' }).catch(() => null)
      const live = await rest(base, service, 'rpc/landing_pages_live', {}).catch(() => [])
      const inspect = [`${SITE}/`, `${SITE}/motors`, `${SITE}/find/car`, ...(live || []).map((l) => `${SITE}/${l.kind === 'cars' ? 'cars' : 'buy'}/${l.slug}`)]
      const g = await gscSync({ inspect })
      if (g.error) return done(false, null, g.error)
      return done(true, await rest(base, service, 'rpc/seo_save_gsc', { p_rows: g.rows, p_index: g.index }))
    }
    if (key === 'backlink_check') {
      const r = await fetch(`${base}/rest/v1/backlinks?select=id,referring_page&order=last_checked.asc.nullsfirst&limit=20`, { headers: { apikey: service, authorization: `Bearer ${service}` } })
      const list = r.ok ? await r.json() : []
      const rows = await Promise.all(list.map(checkBacklink))
      return done(true, await rest(base, service, 'rpc/backlink_checked', { p_rows: rows }))
    }
    if (key === 'backlink_search') {
      if (!process.env.OPENAI_API_KEY) return done(false, null, 'OPENAI_API_KEY not set')
      const q = PROSPECT_QUERIES[Math.floor(Date.now() / (7 * 864e5)) % PROSPECT_QUERIES.length]
      const claim = await rest(base, service, 'rpc/backlink_claim', { p_query: q, p_trigger: 'schedule' })
      if (!claim?.ok) return done(true, { skipped: claim?.why })
      const f = await findProspects(process.env.OPENAI_API_KEY, q)
      const saved = await rest(base, service, 'rpc/backlink_save', { p_run: claim.run, p_items: f.sites, p_cost: Number((f.cost || 0).toFixed(4)), p_error: f.error || null })
      return f.error && !saved.new ? done(false, saved, f.error) : done(true, { query: q, ...saved })
    }
    return done(false, null, `Unknown job ${key}`)
  } catch (e) { return done(false, null, String(e.message || e).slice(0, 300)) }
}
