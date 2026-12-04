// SEO and backlinks on a schedule. Every hour the server claims the jobs that
// are due and hands each one to the background worker (only the quick
// database job runs here): check newly published
// listings (hourly), check our pages (daily), suggest landing pages and
// keywords (twice a day), sync Search Console (daily, once connected), check
// known backlinks and look for new link opportunities (weekly). Each job is
// locked while it runs, waits longer after a failure, and leaves a record.
import { rest } from '../discovery-core.js'
import { runSeoJob, INLINE } from '../seo-jobs.js'
import { dispatch, abandon } from '../worker.js'

export const ORDER = ['seo_new_pages', 'meta_sync', 'seo_audit', 'seo_suggest', 'seo_fix', 'gsc_sync', 'backlink_check', 'backlink_search']
const BUDGET_MS = 16000   // a scheduled function has about 30 seconds; never start a job late

export default async function seoTick() {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !service) return new Response('not configured', { status: 200 })
  const t0 = Date.now()
  const ran = []
  for (const key of ORDER) {
    if (Date.now() - t0 > BUDGET_MS) break
    let ok = false
    try { ok = await rest(base, service, 'rpc/job_claim', { p_key: key, p_force: false }) } catch (e) { return Response.json({ error: `jobs not set up: ${e.message}`, ran }) }
    if (!ok) continue
    if (INLINE.has(key)) { ran.push({ job: key, result: await runSeoJob({ base, service, key }) }); continue }
    const task = { kind: 'seo_job', key }
    try { await dispatch(task); ran.push({ job: key, started: true }) } catch (e) { await abandon(task, e.message, { base, service }); ran.push({ job: key, error: e.message }) }
  }
  return Response.json(ran.length ? { ran } : { due: 0 })
}

export const config = { schedule: '7 * * * *' }
