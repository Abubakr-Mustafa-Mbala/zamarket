// The weekly OpenStreetMap Zambia download for ABM (run by GitHub Actions,
// .github/workflows/osm-zambia.yml). No Overpass server is involved:
//   1. ask ZaMarket which kinds of business the active ABM profiles want;
//   2. filter the Geofabrik Zambia file to those kinds with osmium;
//   3. keep named businesses inside each profile's area;
//   4. send them to ZaMarket in batches, where duplicates are skipped and new
//      businesses enter the usual ABM steps (research, scoring, contacts,
//      drafts for your approval).
// Map data © OpenStreetMap contributors, ODbL 1.0. Every business keeps its
// openstreetmap.org link.
//
// node scripts/osm-extract.mjs zambia-latest.osm.pbf
// env: OSM_INGEST_KEY (the key made in ABM), ZAMARKET_URL (default https://zamarket.shop)
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fromOsm } from '../netlify/abm-core.js'

const LUSAKA = [-15.52, 28.18, -15.30, 28.45]   // the same default as the map search
const KIND = /^[a-z_]+=[a-z_]+$/

// osmium's id: n123 node, w123 way, r123 relation; a2N way area, a2N+1 relation area
export function refOf(id) {
  const m = String(id || '').match(/^([nwra])(\d+)$/)
  if (!m) return null
  const n = Number(m[2])
  if (m[1] === 'n') return { type: 'node', id: n }
  if (m[1] === 'w') return { type: 'way', id: n }
  if (m[1] === 'r') return { type: 'relation', id: n }
  return n % 2 === 0 ? { type: 'way', id: n / 2 } : { type: 'relation', id: (n - 1) / 2 }
}

// The middle of a feature (the centre of its box): enough to say which area it is in.
export function centreOf(geometry) {
  let s = 90, w = 180, n = -90, e = -180, seen = false
  const walk = (c) => {
    if (typeof c?.[0] === 'number') { const [x, y] = c; s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); e = Math.max(e, x); seen = true; return }
    for (const k of c || []) walk(k)
  }
  walk(geometry?.coordinates)
  return seen ? { lat: (s + n) / 2, lon: (w + e) / 2 } : null
}

export const inBox = (pt, bbox) => {
  const [s, w, n, e] = (Array.isArray(bbox) && bbox.length === 4 ? bbox : LUSAKA).map(Number)
  return pt && pt.lat >= s && pt.lat <= n && pt.lon >= w && pt.lon <= e
}

export const hasKind = (tags, kind) => {
  const [k, v] = kind.split('=')
  return String(tags?.[k] || '').split(';').map((x) => x.trim()).includes(v)
}

// geojsonseq text → one element per map object (the way and its area are the same business)
export function parseFeatures(text) {
  const byRef = new Map()
  for (const line of text.split(/[\x1e\n]+/)) {
    if (!line.trim()) continue
    let f
    try { f = JSON.parse(line) } catch { continue }
    const ref = refOf(f.id)
    if (!ref || !f.properties?.name) continue
    const key = `${ref.type}/${ref.id}`
    if (byRef.has(key)) continue
    byRef.set(key, { ...ref, tags: f.properties, centre: centreOf(f.geometry) })
  }
  return [...byRef.values()]
}

// For one profile: its kinds, inside its area, in the same shape the map search makes.
export function rowsFor(profile, elements) {
  const kinds = (profile.kinds || []).filter((k) => KIND.test(k))
  const out = []
  const seen = new Set()
  for (const kind of kinds) {
    const hits = elements.filter((el) => hasKind(el.tags, kind) && inBox(el.centre, profile.bbox))
    for (const row of fromOsm({ elements: hits }, kind, profile.area || 'Lusaka')) {
      if (seen.has(row.osm_ref)) continue
      seen.add(row.osm_ref)
      out.push(row)
    }
  }
  return out
}

async function call(site, key, method, body) {
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(`${site}/api/osm-ingest`, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(30000) }).catch((e) => ({ ok: false, status: 0, json: async () => ({ error: e.message }) }))
    const j = await r.json().catch(() => ({}))
    if (r.ok) return j
    if (attempt >= 3 || [400, 401, 403, 413].includes(r.status)) throw new Error(`ZaMarket answered ${r.status}: ${j.error || 'no detail'}`)
    await new Promise((ok) => setTimeout(ok, 5000 * attempt))
  }
}

async function main() {
  const pbf = process.argv[2]
  const key = process.env.OSM_INGEST_KEY
  const site = (process.env.ZAMARKET_URL || 'https://zamarket.shop').replace(/\/+$/, '')
  if (!pbf || !key) throw new Error('Usage: OSM_INGEST_KEY=… node scripts/osm-extract.mjs zambia-latest.osm.pbf')
  const { profiles = [] } = await call(site, key, 'GET')
  const kinds = [...new Set(profiles.flatMap((p) => (p.kinds || []).filter((k) => KIND.test(k))))]
  console.log(`${profiles.length} active ABM profile(s), ${kinds.length} kind(s) of business: ${kinds.join(', ')}`)
  if (!kinds.length) { console.log('Nothing to look for. Add kinds of business to an ABM profile.'); return }
  const dir = mkdtempSync(join(tmpdir(), 'osm-'))
  execFileSync('osmium', ['tags-filter', pbf, ...kinds.map((k) => `nwr/${k}`), '-o', join(dir, 'f.pbf'), '--overwrite'], { stdio: 'inherit' })
  execFileSync('osmium', ['export', join(dir, 'f.pbf'), '-f', 'geojsonseq', '--add-unique-id=type_id', '-o', join(dir, 'f.seq'), '--overwrite'], { stdio: 'inherit' })
  const elements = parseFeatures(readFileSync(join(dir, 'f.seq'), 'utf8'))
  console.log(`${elements.length} named places of those kinds in Zambia`)
  let failures = 0
  for (const p of profiles) {
    const rows = rowsFor(p, elements)
    let run = null
    let added = 0
    let dup = 0
    for (let i = 0; i < Math.max(rows.length, 1); i += 100) {
      try {
        const res = await call(site, key, 'POST', { profile: p.id, run, rows: rows.slice(i, i + 100), note: { source: 'Geofabrik Zambia extract', matched: rows.length, kinds: p.kinds } })
        run = res.run || run; added += res.new || 0; dup += res.duplicates || 0
      } catch (e) { failures++; console.error(`Profile ${p.name}: ${e.message}`); break }
    }
    console.log(`Profile ${p.name} (${p.area || 'Lusaka'}): ${rows.length} matched, ${added} new, ${dup} already known`)
  }
  if (failures) process.exitCode = 1
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch((e) => { console.error(e.message); process.exitCode = 1 })
