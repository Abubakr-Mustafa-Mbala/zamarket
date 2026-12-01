// The background worker: anything that calls OpenAI, OpenStreetMap or loads
// other websites runs here, in a Netlify background function (up to 15
// minutes), never inside a 10–30 second request or schedule. That limit is
// what left runs "stopped before finishing" while OpenAI kept working (and
// billing) after the server had given up.
//
// The schedule and the "Run now" buttons only claim the work in the database
// (which checks who may, the spending limit and locks) and hand the claim to
// the worker, signed so nobody else can start paid work.
import crypto from 'node:crypto'
import { rest, runCampaign, readPosts, vetPost, note, costBasis } from './discovery-core.js'
import { runAbmStep, osmProbe } from './abm-core.js'
import { runSeoJob } from './seo-jobs.js'

const secret = () => process.env.MACHINE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
export const sign = (task, key = secret()) => crypto.createHmac('sha256', key).update(JSON.stringify(task)).digest('hex')
export function verify(task, sig, key = secret(), now = Date.now()) {
  if (!key || !task || typeof sig !== 'string') return false
  const a = Buffer.from(sign(task, key)); const b = Buffer.from(sig)
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false
  return Math.abs(now - Number(task.at || 0)) < 10 * 60 * 1000   // a signed task is good for 10 minutes
}
const site = () => (process.env.URL || 'https://zamarket.shop').replace(/\/+$/, '')

// Hand a task to the worker. Resolves once Netlify has accepted it (202).
export async function dispatch(task, { base = site(), fetcher = fetch } = {}) {
  const t = { ...task, at: Date.now() }
  let r
  try {
    r = await fetcher(`${base}/.netlify/functions/machine-worker-background`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task: t, sig: sign(t) }), signal: AbortSignal.timeout(8000),
    })
  } catch { throw new Error('Could not start the background worker') }
  if (r.status !== 202 && r.status !== 200) throw new Error(`The background worker did not start (${r.status})`)
  return true
}

// If the hand-over itself fails, close what was claimed so nothing stays locked or reserved.
export async function abandon(task, why, { base, service }) {
  if (task.kind === 'discovery' || task.kind === 'import') return rest(base, service, 'rpc/discovery_save', { p_run: task.claim.run, p_items: [], p_cost: 0, p_rejected: 0, p_rejected_why: {}, p_error: why }).catch(() => null)
  if (task.kind === 'abm') return rest(base, service, task.claim.step === 'abm_people' ? 'rpc/abm_save_people' : 'rpc/abm_save', { p_run: task.claim.run, p_items: [], p_cost: 0, p_error: why }).catch(() => null)
  if (task.kind === 'seo_job') return rest(base, service, 'rpc/job_done', { p_key: task.key, p_ok: false, p_result: { status: 'failed' }, p_error: why }).catch(() => null)
  return null
}

const get = async (base, service, path) => {
  const r = await fetch(`${base}/rest/v1/${path}`, { headers: { apikey: service, authorization: `Bearer ${service}` }, signal: AbortSignal.timeout(8000) })
  return r.ok ? r.json() : []
}
// Netlify retries a background function that fails, so every task first checks
// it is still open: a retry never pays twice.
const runOpen = async (base, service, run) => ((await get(base, service, `discovery_runs?id=eq.${run}&select=status`))[0]?.status === 'running')

export async function runTask(task, env = process.env) {
  const base = env.VITE_SUPABASE_URL; const service = env.SUPABASE_SERVICE_ROLE_KEY; const apiKey = env.OPENAI_API_KEY
  if (!base || !service) return { skipped: 'not configured' }
  if (task.kind === 'discovery') {
    if (!(await runOpen(base, service, task.claim.run))) return { skipped: 'run already closed' }
    const c = task.claim.campaign || {}
    const known = c.id ? (await get(base, service, `buying_opportunities?campaign_id=eq.${c.id}&select=source_url&order=discovered_at.desc&limit=25`)).map((x) => x.source_url) : []
    return runCampaign({ base, service, apiKey, claim: task.claim, known })
  }
  if (task.kind === 'import') {
    if (!(await runOpen(base, service, task.claim.run))) return { skipped: 'run already closed' }
    const rows = task.rows || []
    const read = await readPosts(apiKey, rows)
    const items = []; const why = {}; let dropped = 0
    for (const [i, row] of rows.entries()) {
      const p = (read.posts || []).find((x) => x?.url === `#${i}`) || (read.posts || [])[i]
      const link = /^https?:\/\//i.test(row.url) ? row.url : `pasted:${task.at.toString(36)}-${i}-${row.text.slice(0, 40).replace(/[^a-z0-9]+/gi, '-')}`
      const v = await vetPost(p ? { ...p, contact_public: p.contact_public || row.contact || null, posted_on: p.posted_on || row.date || null } : null, { givenText: `${row.text}\n${row.contact}`, givenUrl: link })
      if (v.item) items.push(v.item); else { dropped += 1; why[v.drop] = (why[v.drop] || 0) + 1 }
    }
    const saved = await rest(base, service, 'rpc/discovery_save', { p_run: task.claim.run, p_items: items, p_cost: Number((read.cost || 0).toFixed(4)), p_rejected: dropped, p_rejected_why: why, p_error: read.error || null })
    await note(base, service, task.claim.run, read.error ? read.diag?.outcome || 'provider_error' : items.length ? 'ok' : 'all_rejected', { ...(read.diag || {}), candidates: rows.length, kept: items.length, why }, costBasis(read))
    return saved
  }
  if (task.kind === 'abm') {
    if (!(await runOpen(base, service, task.claim.run))) return { skipped: 'run already closed' }
    const known = task.claim.step === 'abm_web' ? (await get(base, service, `business_accounts?profile_id=eq.${task.claim.profile.id}&select=name&order=created_at.desc&limit=60`)).map((x) => x.name) : []
    return runAbmStep({ base, service, apiKey, claim: task.claim, rest, known })
  }
  if (task.kind === 'seo_job') {
    const j = (await get(base, service, `automation_jobs?key=eq.${encodeURIComponent(task.key)}&select=running_until`))[0]
    if (!j?.running_until || Date.parse(j.running_until) < Date.now()) return { skipped: 'job not claimed' }
    return runSeoJob({ base, service, key: task.key })
  }
  if (task.kind === 'osm_probe') {
    const t0 = Date.now()
    const detail = await osmProbe()
    await fetch(`${base}/rest/v1/automation_runs`, { method: 'POST', headers: { apikey: service, authorization: `Bearer ${service}`, 'content-type': 'application/json', prefer: 'return=minimal' },
      body: JSON.stringify({ job: 'osm_probe', ok: detail.status.some((x) => x.status === 200), detail, ms: Date.now() - t0 }), signal: AbortSignal.timeout(8000) }).catch(() => null)
    return { probed: detail.status.map((x) => x.status) }
  }
  return { skipped: 'unknown task' }
}
