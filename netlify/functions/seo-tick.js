// SEO and backlinks on a schedule. Every hour the server runs the one job
// that is due: check our pages (daily), suggest landing pages and keywords
// (twice a day), sync Search Console (daily, once connected), check known
// backlinks and look for new link opportunities (weekly). Each job is locked
// while it runs, waits longer after a failure, and leaves a record.
import { rest } from '../discovery-core.js'
import { runSeoJob } from '../seo-jobs.js'

const ORDER = ['seo_audit', 'seo_suggest', 'gsc_sync', 'backlink_check', 'backlink_search']

export default async function seoTick() {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !service) return new Response('not configured', { status: 200 })
  for (const key of ORDER) {
    let ok = false
    try { ok = await rest(base, service, 'rpc/job_claim', { p_key: key, p_force: false }) } catch (e) { return Response.json({ error: `jobs not set up: ${e.message}` }) }
    if (!ok) continue
    return Response.json({ job: key, result: await runSeoJob({ base, service, key }) })
  }
  return Response.json({ due: 0 })
}

export const config = { schedule: '7 * * * *' }
