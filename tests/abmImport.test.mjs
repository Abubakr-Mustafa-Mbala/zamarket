import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { importRow } from '../src/lib/machine.js'
import { osmFind, OSM_UA } from '../netlify/abm-core.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const sql = read('supabase/migrations/20261201i_osm_reliability_REVIEW.sql')

test('an Overpass Turbo export is read as it is: kind, contacts, address and the map link', () => {
  const r = importRow({ name: 'Madison Insurance', office: 'insurance', 'contact:website': 'madison.co.zm', phone: '', 'contact:phone': '+260 211 111;+260 977', 'addr:street': 'Cairo Road', 'addr:city': 'Lusaka', '@type': 'node', '@id': '42' })
  assert.equal(r.industry, 'office=insurance')
  assert.equal(r.website, 'https://madison.co.zm/')
  assert.equal(r.phone, '+260 211 111')
  assert.equal(r.address, 'Cairo Road, Lusaka')
  assert.equal(r.osm_ref, 'node/42')
  assert.deepEqual(r.facts.map((f) => f.kind), ['kind', 'in_area'])
  assert.equal(r.facts[0].url, 'https://www.openstreetmap.org/node/42')
  assert.match(r.facts[0].fact, /an insurance office/)
  const bank = importRow({ name: 'Zanaco Arcades', amenity: 'bank', '@type': 'way', '@id': '7' })
  assert.equal(bank.industry, 'amenity=bank')
  // our own columns still work, with no made-up facts
  const own = importRow({ name: 'Acme Ltd', website: 'https://acme.zm', industry: 'office=company', email: 'not-an-email' })
  assert.deepEqual(own.facts, [])
  assert.equal(own.email, null)
  assert.equal(importRow({ name: '' }), null)
})

test('imports enter the same ABM steps, in one run, with only map links kept as sources', () => {
  assert.match(sql, /res := abm_save\(run, items, 0, null\);/)
  assert.match(sql, /where f->>'url' ~ '\^https:\/\/www\\\.openstreetmap\\\.org\/\(node\|way\|relation\)\/\[0-9\]\+\$' and f->>'kind' in \('kind', 'in_area'\)/)
  assert.match(sql, /update abm_profiles set next_run_at = least\(next_run_at, now\(\)\) where id = p_profile/)
  assert.match(read('src/pages/marketing/Abm.jsx'), /import_business_accounts/)
})

test('OpenStreetMap: identified, at most two attempts 30 seconds apart, then the source pauses', async () => {
  const waits = []
  const realTimeout = globalThis.setTimeout
  globalThis.setTimeout = (fn, ms) => { waits.push(ms); return realTimeout(fn, 0) }
  let ua = ''; let n = 0
  globalThis.fetch = async (url, init) => { n += 1; ua = init.headers['user-agent']; return new Response('', { status: 429, headers: { 'retry-after': '60' } }) }
  try {
    const r = await osmFind('office=company', null, 'Lusaka')
    assert.equal(n, 2)
    assert.ok(waits.some((w) => w >= 60000), 'waits as long as the server asks (at least 30 seconds)')
    assert.equal(ua, OSM_UA)
    assert.match(r.error, /pause for 12 hours/)
  } finally { globalThis.setTimeout = realTimeout }
  assert.match(sql, /perform source_pause\('osm', 720,/)
  assert.match(sql, /if fails = 3 then perform source_pause\(new\.source, 360,/)
  assert.match(sql, /when src_ok\('osm'\) then 'osm'/)
  assert.match(sql, /is paused until/)
})

test('connection test: reads what each Overpass server says to us, and only sends a tiny query when a slot is free', async () => {
  const { osmProbe } = await import('../netlify/abm-core.js')
  const sent = []
  globalThis.fetch = async (url, init = {}) => {
    sent.push([String(url), init.method || 'GET'])
    if (String(url).startsWith('https://overpass-api.de/api/status')) return new Response('Connected as: 3.120.44.5\nCurrent time: 2026-12-01T16:00:00Z\nRate limit: 2\n2 slots available now.', { status: 200 })
    if (String(url).startsWith('https://overpass-api.de/api/interpreter')) return new Response('{"elements":[]}', { status: 200 })
    return new Response('<html>Bad Gateway</html>', { status: 502 })
  }
  const r = await osmProbe({ ms: 1000 })
  assert.equal(r.status[0].seen_as, '3.120.44.5')
  assert.equal(r.status[0].slots, '2')
  assert.equal(r.status[1].status, 502)
  assert.equal(r.status[1].body, 'Bad Gateway')
  assert.equal(r.query.status, 200)
  assert.equal(sent.filter(([, m]) => m === 'POST').length, 1, 'one tiny query at most')
  globalThis.fetch = async () => new Response('Connected as: 3.1.1.1\nRate limit: 2\nSlot available after: 2026-12-01T16:01:00Z, in 30 seconds.', { status: 200 })
  const busy = await osmProbe({ ms: 1000 })
  assert.equal(busy.query, null)
  assert.match(read('supabase/migrations/20261201j_osm_probe_REVIEW.sql'), /interval '15 minutes'/)
})
