// Lead discovery on a schedule. Every 20 minutes the server looks for
// campaigns that are due and runs one (searches take a while, and a scheduled
// run has about 30 seconds). It runs whether or not anyone is online. Every
// run is recorded; failures wait longer before the next try; spending stops
// at the monthly limit (the database refuses the run).
import { rest, runCampaign } from '../discovery-core.js'

export default async function discoverTick() {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  const apiKey = process.env.OPENAI_API_KEY
  if (!base || !service) return new Response('not configured', { status: 200 })
  const out = {}
  try { await rest(base, service, 'rpc/discovery_housekeeping', {}) } catch (e) { out.housekeeping = String(e.message || e).slice(0, 200) }
  if (!apiKey) return Response.json({ ...out, skipped: 'OPENAI_API_KEY not set' })
  let due = []
  try { due = await rest(base, service, 'rpc/discovery_due', {}) || [] } catch (e) { return Response.json({ ...out, error: `discovery not set up: ${e.message}` }) }
  const c = due[0]
  if (!c) return Response.json({ ...out, due: 0 })
  try {
    const claim = await rest(base, service, 'rpc/discovery_claim', { p_campaign: c.id, p_source: 'web_search', p_trigger: 'schedule' })
    if (!claim?.ok) return Response.json({ ...out, skipped: claim?.why })
    out.result = await runCampaign({ base, service, apiKey, claim })
  } catch (e) { out.error = String(e.message || e).slice(0, 300) }
  return Response.json(out)
}

export const config = { schedule: '*/20 * * * *' }
