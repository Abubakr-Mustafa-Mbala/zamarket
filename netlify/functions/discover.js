// Lead discovery for the team: "Run now" on a campaign, ABM steps, SEO jobs,
// and importing posts found by hand (pasted, or a CSV). The database decides
// who may do this and whether there is money left this month; the browser is
// never trusted. The work itself goes to the background worker (a search can
// take a minute or two), and the screen follows the run until it is done.
import { rest } from '../discovery-core.js'
import { runSeoJob, INLINE } from '../seo-jobs.js'
import { dispatch, abandon } from '../worker.js'

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export default async function discover(request) {
  if (request.method !== 'POST') return json(405, { error: 'Method not allowed' })
  if (Number(request.headers.get('content-length') || 0) > 60000) return json(413, { error: 'Too much at once. Import up to 20 posts at a time.' })
  const base = process.env.VITE_SUPABASE_URL
  const anon = process.env.VITE_SUPABASE_ANON_KEY
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  const apiKey = process.env.OPENAI_API_KEY
  if (!base || !anon || !service) return json(503, { error: 'The server is not set up (SUPABASE_SERVICE_ROLE_KEY missing on Netlify).' })
  if (!apiKey) return json(503, { error: 'Add OPENAI_API_KEY on Netlify to use lead discovery.' })
  const token = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) return json(401, { error: 'Please sign in first' })
  let input
  try { input = await request.json() } catch { return json(400, { error: 'Invalid request' }) }
  const campaign = uuid.test(String(input?.campaign_id || '')) ? input.campaign_id : null

  // The claim is made as the signed-in person: only the team gets through.
  const claimAs = (source, trigger) => rest(base, anon, 'rpc/discovery_claim', { p_campaign: campaign, p_source: source, p_trigger: trigger }, token)
  const start = async (task) => {
    try { await dispatch(task) } catch (e) { await abandon(task, e.message, { base, service }); return json(502, { error: `${e.message}. Nothing was spent; try again in a minute.` }) }
    return json(202, { queued: true, run: task.claim?.run || null, job: task.key || null })
  }
  try {
    if (input.action === 'run') {
      if (!campaign) return json(400, { error: 'Pick a campaign' })
      const claim = await claimAs('web_search', 'manual')
      if (!claim?.ok) return json(409, { error: claim?.why || 'Could not start' })
      return start({ kind: 'discovery', claim })
    }
    if (input.action === 'job') {
      // "Run now" for an SEO or backlink job: the database checks it is the team and not already running
      const key = ['seo_new_pages', 'seo_audit', 'seo_suggest', 'seo_fix', 'gsc_sync', 'backlink_check', 'backlink_search', 'meta_sync'].includes(input.key) ? input.key : null
      if (!key) return json(400, { error: 'Unknown job' })
      const ok = await rest(base, anon, 'rpc/job_claim', { p_key: key, p_force: true }, token)
      if (!ok) return json(409, { error: 'That job is running already or switched off' })
      if (INLINE.has(key)) return json(200, { result: await runSeoJob({ base, service, key }) })
      return start({ kind: 'seo_job', key })
    }
    if (input.action === 'osm_probe') {
      // the team only, and at most every 15 minutes (the database checks both)
      const ok = await rest(base, anon, 'rpc/osm_probe_claim', {}, token).catch((e) => {
        if (e.status === 404) { e.status = 0; e.message = 'The connection test needs SQL 53. Run SQL 53 in Supabase, then try again.' }
        throw e
      })
      if (!ok?.ok) return json(409, { error: ok?.why || 'Not now' })
      try { await dispatch({ kind: 'osm_probe' }) } catch (e) { return json(502, { error: e.message }) }
      return json(202, { queued: true })
    }
    if (input.action === 'abm') {
      // ABM step by hand: find businesses (map or web), research waiting ones, or name decision-makers
      const profile = uuid.test(String(input?.profile_id || '')) ? input.profile_id : null
      if (!profile) return json(400, { error: 'Pick a profile' })
      const step = ['company_site', 'abm_web', 'abm_people'].includes(input.step) ? input.step : 'osm'
      const claim = await rest(base, anon, 'rpc/abm_claim', { p_profile: profile, p_step: step, p_trigger: 'manual' }, token)
      if (!claim?.ok) return json(409, { error: claim?.why || 'Could not start' })
      return start({ kind: 'abm', claim: { ...claim, step } })
    }
    if (input.action === 'import') {
      const source = input.source === 'csv' ? 'csv' : 'paste'
      const rows = (Array.isArray(input.items) ? input.items : []).slice(0, 20)
        .map((r) => ({ text: String(r?.text || '').slice(0, 2000).trim(), url: String(r?.url || '').trim().slice(0, 500), date: String(r?.date || '').slice(0, 10), contact: String(r?.contact || '').slice(0, 120) }))
        .filter((r) => r.text.length >= 12)
      if (!rows.length) return json(400, { error: 'Paste the post’s words (at least a sentence).' })
      const claim = await claimAs(source, 'import')
      if (!claim?.ok) return json(409, { error: claim?.why || 'Could not start' })
      return start({ kind: 'import', claim, rows })
    }
    return json(400, { error: 'Unknown action' })
  } catch (e) {
    if (e.status === 401) return json(401, { error: 'Your sign-in has expired' })
    if (e.status === 403 || /Not allowed/.test(e.message)) return json(403, { error: 'Only the team can use lead discovery' })
    // a missing database function: say which one, so the right SQL file gets run
    if (e.status === 404) return json(503, { error: `A database update is missing (${String(e.message || '').match(/function [\w.]+/)?.[0] || 'a function'}). Run the latest SQL file in Supabase.` })
    return json(502, { error: String(e.message || e).slice(0, 300) })
  }
}

export const config = { path: '/api/discover' }
