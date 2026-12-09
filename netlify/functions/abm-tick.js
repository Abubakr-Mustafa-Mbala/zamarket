// ABM on a schedule: every 30 minutes the server takes one profile that is
// due, claims its next step (map, web, websites or decision-makers; the
// database checks the shared spending limit) and hands it to the background
// worker. Runs whether or not anyone is online; every step is recorded.
import { rest } from '../discovery-core.js'
import { dispatch, abandon } from '../worker.js'

export default async function abmTick() {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !service) return new Response('not configured', { status: 200 })
  let due = []
  try { due = await rest(base, service, 'rpc/abm_due', {}) || [] } catch (e) { return Response.json({ error: `ABM not set up: ${e.message}` }) }
  if (!due.length) return Response.json({ due: 0 })
  // Remember why a profile could not run (for example its monthly limit), so
  // the ABM page and the briefing can say why it stopped instead of going
  // quiet. A blocked profile no longer holds up the next one in line.
  const note = (id, why) => fetch(`${base}/rest/v1/abm_profiles?id=eq.${id}`, {
    method: 'PATCH', headers: { apikey: service, authorization: `Bearer ${service}`, 'content-type': 'application/json', prefer: 'return=minimal' },
    body: JSON.stringify({ last_error: why }), signal: AbortSignal.timeout(6000),
  }).catch(() => null)
  const skipped = []
  for (const next of due) {
    try {
      const claim = await rest(base, service, 'rpc/abm_claim', { p_profile: next.id, p_step: next.step, p_trigger: 'schedule' })
      if (!claim?.ok) {
        const why = claim?.why || 'Could not start'
        if (!/^Already running/.test(why)) await note(next.id, `Stopped: ${why}`)
        skipped.push(why)
        continue
      }
      await note(next.id, null)
      const task = { kind: 'abm', claim }
      try { await dispatch(task) } catch (e) { await abandon(task, e.message, { base, service }); return Response.json({ error: e.message }) }
      return Response.json({ started: claim.run, step: claim.step })
    } catch (e) { return Response.json({ error: String(e.message || e).slice(0, 300) }) }
  }
  return Response.json({ skipped })
}

export const config = { schedule: '*/30 * * * *' }
