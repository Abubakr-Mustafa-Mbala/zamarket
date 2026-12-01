// The door for the weekly OpenStreetMap Zambia download (a GitHub job).
// The job holds one narrow key (made once by the founder in ABM; only its
// fingerprint is kept in the database). With it the job can do two things
// and nothing else: read which kinds of business the ABM profiles want, and
// add businesses it found. It never sees the database's own keys.
//
// GET  /api/osm-ingest            → { profiles: [{ id, name, area, bbox, kinds, disqualify }] }
// POST /api/osm-ingest  { profile, rows: [...≤200], run?, note? } → what was added
import { rest } from '../discovery-core.js'

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export default async function osmIngest(request) {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !service) return json(503, { error: 'The server is not set up (SUPABASE_SERVICE_ROLE_KEY missing on Netlify).' })
  const key = (request.headers.get('authorization') || '').match(/^Bearer\s+(zmosm_[a-f0-9]{20,100})$/i)?.[1]
  if (!key) return json(401, { error: 'Missing or malformed key' })
  try {
    const ok = await rest(base, service, 'rpc/osm_ingest_ok', { p_key: key })
    if (ok !== true) return json(403, { error: 'Key not accepted (made a new one? update the GitHub secret) or the weekly download is switched off' })
    if (request.method === 'GET') return json(200, { profiles: await rest(base, service, 'rpc/osm_extract_profiles', {}) })
    if (request.method !== 'POST') return json(405, { error: 'Method not allowed' })
    if (Number(request.headers.get('content-length') || 0) > 400000) return json(413, { error: 'Send up to 200 rows at a time' })
    let input
    try { input = await request.json() } catch { return json(400, { error: 'Invalid JSON' }) }
    if (!uuid.test(String(input?.profile || ''))) return json(400, { error: 'Unknown profile' })
    const rows = Array.isArray(input.rows) ? input.rows.slice(0, 200) : []
    const res = await rest(base, service, 'rpc/osm_extract_save', {
      p_profile: input.profile, p_rows: rows, p_run: uuid.test(String(input.run || '')) ? input.run : null,
      p_note: input.note && typeof input.note === 'object' ? input.note : null,
    })
    return json(200, res)
  } catch (e) {
    if (e.status === 404) return json(503, { error: 'Run SQL 54 in Supabase first' })
    return json(502, { error: String(e.message || e).slice(0, 300) })
  }
}

export const config = { path: '/api/osm-ingest' }
