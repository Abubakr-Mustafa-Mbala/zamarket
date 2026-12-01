// ABM on a schedule: every 30 minutes the server takes one profile that is
// due and either finds businesses of its next kind (OpenStreetMap) or reads
// up to three new businesses' websites. Runs whether or not anyone is online;
// every step is recorded; spending shares the lead discovery limit.
import { rest } from '../discovery-core.js'
import { runAbmStep } from '../abm-core.js'

export default async function abmTick() {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !service) return new Response('not configured', { status: 200 })
  let due = []
  try { due = await rest(base, service, 'rpc/abm_due', {}) || [] } catch (e) { return Response.json({ error: `ABM not set up: ${e.message}` }) }
  const next = due[0]
  if (!next) return Response.json({ due: 0 })
  try {
    const claim = await rest(base, service, 'rpc/abm_claim', { p_profile: next.id, p_step: next.step, p_trigger: 'schedule' })
    if (!claim?.ok) return Response.json({ skipped: claim?.why })
    return Response.json({ result: await runAbmStep({ base, service, apiKey: process.env.OPENAI_API_KEY, claim, rest }) })
  } catch (e) { return Response.json({ error: String(e.message || e).slice(0, 300) }) }
}

export const config = { schedule: '*/30 * * * *' }
