// Lead discovery on a schedule. Every 20 minutes the server tidies up, takes
// the campaign that is due, claims it (the database checks the spending limit
// and locks it) and hands the search to the background worker, which has up
// to 15 minutes. Runs whether or not anyone is online.
import { rest } from '../discovery-core.js'
import { dispatch, abandon } from '../worker.js'

export default async function discoverTick() {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !service) return new Response('not configured', { status: 200 })
  const out = {}
  try { await rest(base, service, 'rpc/discovery_housekeeping', {}) } catch (e) { out.housekeeping = String(e.message || e).slice(0, 200) }
  if (!process.env.OPENAI_API_KEY) return Response.json({ ...out, skipped: 'OPENAI_API_KEY not set' })
  let due = []
  try { due = await rest(base, service, 'rpc/discovery_due', {}) || [] } catch (e) { return Response.json({ ...out, error: `discovery not set up: ${e.message}` }) }
  const c = due[0]
  if (!c) return Response.json({ ...out, due: 0 })
  try {
    const claim = await rest(base, service, 'rpc/discovery_claim', { p_campaign: c.id, p_source: 'web_search', p_trigger: 'schedule' })
    if (!claim?.ok) return Response.json({ ...out, skipped: claim?.why })
    const task = { kind: 'discovery', claim }
    try { await dispatch(task); out.started = claim.run } catch (e) { await abandon(task, e.message, { base, service }); out.error = e.message }
  } catch (e) { out.error = String(e.message || e).slice(0, 300) }
  return Response.json(out)
}

export const config = { schedule: '*/20 * * * *' }
