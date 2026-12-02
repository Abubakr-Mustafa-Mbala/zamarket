// SQL 54: inquiries, paid-ad channels, Meta reporting, the weekly OpenStreetMap download.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { channelFromSearch, paidChannel, cleanChannel, detectChannel } from '../src/lib/channel.js'
import { setupSteps, perInquiry, barHeights, inqLabel } from '../src/lib/inquiries.js'
import { metaConfig, metaSync, graph } from '../netlify/meta-core.js'
import { refOf, centreOf, inBox, hasKind, parseFeatures, rowsFor } from '../scripts/osm-extract.mjs'

const sql = readFileSync(new URL('../supabase/migrations/20261201k_inquiries_REVIEW.sql', import.meta.url), 'utf8')
const bundle = readFileSync(new URL('../supabase/run-in-supabase.sql', import.meta.url), 'utf8')

test('a Google ad click is told apart from a free search visit', () => {
  assert.equal(channelFromSearch('?gclid=abc'), 'googleads')
  assert.equal(channelFromSearch('?gbraid=x'), 'googleads')
  assert.equal(channelFromSearch('?utm_source=google&utm_medium=cpc'), 'googleads')
  assert.equal(detectChannel('', 'https://www.google.com/'), 'search')
  assert.equal(detectChannel('?gclid=1', 'https://www.google.com/'), 'googleads')
})

test('a Meta ad is paid only when it says so; fbclid alone is a free share', () => {
  assert.equal(channelFromSearch('?src=metaads'), 'metaads')
  assert.equal(channelFromSearch('?utm_source=facebook&utm_medium=paid'), 'metaads')
  assert.equal(channelFromSearch('?utm_source=ig&utm_medium=paid_social'), 'metaads')
  assert.equal(channelFromSearch('?fbclid=xyz'), '')
  assert.equal(detectChannel('?fbclid=xyz', 'https://m.facebook.com/'), 'facebook')
  assert.equal(paidChannel(new URLSearchParams('utm_source=newsletter&utm_medium=cpc')), '')
  assert.equal(cleanChannel('googleads'), 'googleads')
  assert.equal(channelFromSearch('?src=status&gclid=1'), 'status')   // our own tag wins
})

test('the database keeps the new channel names intact', () => {
  // track_event keeps [a-z] only, up to 20 characters
  for (const c of ['googleads', 'metaads']) assert.equal(c.replace(/[^a-z]/g, '').slice(0, 20), c)
})

test('set-up steps, cost per inquiry and bar heights', () => {
  const steps = setupSteps({ tracking: { analytics: true, pixel: false, usd_rate: 27 }, social: { state: 'needs_credentials' }, channels: [{ channel: 'googleads', spend: 60 }] })
  assert.deepEqual(steps.map((s) => [s.key, s.done]), [['analytics', true], ['pixel', false], ['meta', false], ['rate', true], ['google', true]])
  assert.equal(perInquiry(60, 4), 15)
  assert.equal(perInquiry(60, 0), null)
  assert.equal(perInquiry(0, 3), null)
  assert.deepEqual(barHeights([{ total: 2 }, { total: 10 }, { total: 0 }], 5), [20, 100, 0])
  assert.deepEqual(barHeights([{ total: 1 }], 4), [25])
  assert.equal(inqLabel('googleads'), 'Google ads')
  assert.equal(inqLabel('direct'), 'Came straight to the site')
})

test('SQL 54: inquiries counted once per person a day, from taps and requests, plus Meta ad chats', () => {
  assert.match(sql, /distinct on \(e\.visitor, lusaka_date\(e\.created_at\)\)/)
  assert.match(sql, /e\.kind in \('whatsapp', 'call', 'enquiry'\)/)
  assert.match(sql, /chats > 0/)
  assert.match(sql, /perform discovery_staff\(\);\s+d0 := today/)
  assert.match(sql, /'revenue', case when money then/)   // sales only for those allowed
})

test('SQL 54: buyer web search off, Overpass replaced, Meta job scheduled', () => {
  assert.match(sql, /update public\.discovery_sources set enabled = false where key = 'web_search'/)
  assert.match(sql, /key = 'osm' and enabled/)
  assert.match(sql, /\('meta_sync', 'Facebook, Instagram and Meta ads: posts, reach, ad spend', 360\)/)
})

test('SQL 54: the briefing gets inquiries without losing what it had', () => {
  assert.match(sql, /alter function public\.build_briefing\(\) rename to build_briefing_core/)
  assert.match(sql, /select build_briefing_core\(\) \|\| jsonb_build_object\('inquiries', inquiries_24h\(\)\)/)
  assert.match(sql, /regexp_replace\(core, E'RESULTS\\n', part \|\| E'RESULTS\\n'\)/)
})

test('SQL 54: the GitHub key is narrow and stored only as a fingerprint', () => {
  assert.match(sql, /osm_ingest_hash = encode\(sha256\(convert_to\(k, 'UTF8'\)\), 'hex'\)/)
  assert.match(sql, /if not is_founder\(\) then raise exception 'Only the founder can make this key'/)
  for (const fn of ['osm_ingest_ok(text)', 'osm_extract_profiles()', 'osm_extract_save(uuid, jsonb, uuid, jsonb)', 'social_save(jsonb)']) {
    assert.match(sql, new RegExp(`revoke all on function public\\.${fn.replace(/[()]/g, '\\$&')} from public, anon, authenticated; grant execute on function public\\.${fn.replace(/[()]/g, '\\$&')} to service_role`))
  }
  // only map links survive as facts; at most 200 rows a call
  assert.match(sql, /openstreetmap\\\.org\/\(node\|way\|relation\)/)
  assert.match(sql, /jsonb_array_length\(p_rows\) > 200/)
})

test('SQL 54 is the last section of the bundle', () => {
  assert.match(bundle, /-- SECTION 54 of 56 — 20261201k_inquiries_REVIEW\.sql/)
  assert.doesNotMatch(bundle, /SECTION \d+ of 54 —/)
})

// ---- Meta reporting --------------------------------------------------------
const fakeMeta = (routes, calls = []) => async (url) => {
  const u = new URL(url)
  calls.push(u)
  const path = u.pathname.replace(/^\/v[\d.]+\//, '')
  const metric = u.searchParams.get('metric')
  const key = metric ? `${path}?${metric}` : path
  const hit = routes[key] ?? routes[path]
  const body = typeof hit === 'function' ? hit(u) : hit
  if (!body) return { ok: false, status: 400, json: async () => ({ error: { message: `no route ${key}` } }) }
  return { ok: !body.error, status: body.error ? 400 : 200, json: async () => body }
}

test('Meta: not connected means no calls at all', () => {
  assert.equal(metaConfig({}), null)
  const c = metaConfig({ META_ACCESS_TOKEN: ' tok ', META_AD_ACCOUNT_ID: 'act_123', META_PAGE_ID: '99' })
  assert.deepEqual([c.token, c.adAccount, c.pageId], ['tok', '123', '99'])
})

test('Meta: page, posts, Instagram and ad days in one payload; refused metrics stay empty', async () => {
  const calls = []
  const f = fakeMeta({
    'me/accounts': { data: [{ id: '10', name: 'ZaMarket', access_token: 'PAGETOKEN', instagram_business_account: { id: '20', username: 'zamarket' } }] },
    '10/posts': { data: [{ id: '10_1', message: 'Toyota Vitz for sale', created_time: '2026-11-30T10:00:00+0000', permalink_url: 'https://www.facebook.com/10/posts/1', reactions: { summary: { total_count: 12 } }, comments: { summary: { total_count: 3 } }, shares: { count: 2 }, attachments: { data: [{ media_type: 'video' }] } }] },
    '10_1/insights?post_total_media_view_unique': { data: [{ name: 'post_total_media_view_unique', values: [{ value: 900 }] }] },
    '10_1/insights?post_media_view': { error: { message: 'invalid metric' } },
    '10_1/insights?post_clicks': { data: [{ name: 'post_clicks', values: [{ value: 41 }] }] },
    '20/media': { data: [{ id: '555', caption: 'Reel', media_type: 'VIDEO', media_product_type: 'REELS', permalink: 'https://www.instagram.com/reel/x/', timestamp: '2026-11-29T10:00:00+0000', like_count: 50, comments_count: 4 }] },
    '555/insights?reach,views,saved,shares,total_interactions': { data: [{ name: 'reach', values: [{ value: 700 }] }, { name: 'views', values: [{ value: 1500 }] }, { name: 'saved', values: [{ value: 9 }] }] },
    'act_77': { name: 'ZaMarket ads', currency: 'USD' },
    'act_77/insights': { data: [{ date_start: '2026-11-30', spend: '3.1', clicks: '40', impressions: '5000', actions: [{ action_type: 'onsite_conversion.messaging_conversation_started_7d', value: '4' }, { action_type: 'link_click', value: '40' }] }] },
  }, calls)
  const m = await metaSync({ token: 'TOK', pageId: null, adAccount: '77', secret: 's', version: 'v25.0' }, { fetcher: f })
  assert.equal(m.error, undefined)
  assert.equal(m.page_name, 'ZaMarket')
  assert.equal(m.ig_name, 'zamarket')
  const fb = m.posts.find((p) => p.id === 'fb:10_1')
  assert.deepEqual([fb.reach, fb.views, fb.clicks, fb.likes, fb.shares, fb.kind], [900, undefined, 41, 12, 2, 'video'])
  const ig = m.posts.find((p) => p.id === 'ig:555')
  assert.deepEqual([ig.reach, ig.views, ig.saves, ig.likes], [700, 1500, 9, 50])
  assert.deepEqual(m.ads, [{ day: '2026-11-30', spend: '3.10', clicks: 40, impressions: 5000, chats: 4 }])
  assert.equal(m.currency, 'USD')
  assert.deepEqual(m.parts, { page: 'ok', instagram: 'ok', ads: 'ok' })
  // Page calls use the Page's own token; every call is signed when an app secret is set
  assert.ok(calls.filter((u) => u.pathname.includes('10_1')).every((u) => u.searchParams.get('access_token') === 'PAGETOKEN'))
  assert.ok(calls.every((u) => /^[a-f0-9]{64}$/.test(u.searchParams.get('appsecret_proof'))))
})

test('Meta: a bad token is reported, never invented', async () => {
  const f = fakeMeta({ 'me/accounts': { error: { message: 'Invalid OAuth access token' } }, me: { error: { message: 'Invalid OAuth access token' } } })
  const m = await metaSync({ token: 'BAD', adAccount: null, version: 'v25.0' }, { fetcher: f })
  assert.match(m.error, /Invalid OAuth/)
  assert.equal(m.posts.length, 0)
  assert.match(m.parts.ads, /Not connected/)
})

test('Meta: one Graph call never throws', async () => {
  const g = graph({ token: 't', version: 'v25.0' }, async () => { throw new Error('The operation was aborted due to timeout') })
  assert.deepEqual(await g('me'), { error: 'Meta did not answer in 20 seconds' })
})

// ---- The weekly OpenStreetMap download --------------------------------------
const SEQ = [
  { type: 'Feature', id: 'n1', geometry: { type: 'Point', coordinates: [28.28, -15.41] }, properties: { office: 'insurance', name: 'Madison Insurance', phone: '+260 211 111111', website: 'madison.co.zm' } },
  { type: 'Feature', id: 'n5', geometry: { type: 'Point', coordinates: [28.2, -12.8] }, properties: { office: 'insurance', name: 'Ndola Insure' } },
  { type: 'Feature', id: 'n6', geometry: { type: 'Point', coordinates: [28.29, -15.42] }, properties: { amenity: 'bank' } },
  { type: 'Feature', id: 'w10', geometry: { type: 'LineString', coordinates: [[28.3, -15.4], [28.31, -15.4], [28.31, -15.39], [28.3, -15.4]] }, properties: { amenity: 'bank', name: 'Zanaco Cairo Road', 'addr:street': 'Cairo Road' } },
  { type: 'Feature', id: 'a20', geometry: { type: 'MultiPolygon', coordinates: [[[[28.3, -15.4], [28.31, -15.4], [28.31, -15.39], [28.3, -15.4]]]] }, properties: { amenity: 'bank', name: 'Zanaco Cairo Road' } },
  { type: 'Feature', id: 'a41', geometry: { type: 'MultiPolygon', coordinates: [[[[28.32, -15.41], [28.33, -15.41], [28.33, -15.40], [28.32, -15.41]]]] }, properties: { office: 'company;insurance', name: 'Multi Ltd', disused: 'yes' } },
].map((f) => '\x1e' + JSON.stringify(f)).join('\n')

test('osmium ids: nodes, ways, relations and areas', () => {
  assert.deepEqual(refOf('n12'), { type: 'node', id: 12 })
  assert.deepEqual(refOf('a20'), { type: 'way', id: 10 })
  assert.deepEqual(refOf('a41'), { type: 'relation', id: 20 })
  assert.equal(refOf('x1'), null)
  assert.deepEqual(centreOf({ type: 'Point', coordinates: [28, -15] }), { lat: -15, lon: 28 })
  assert.ok(inBox({ lat: -15.4, lon: 28.3 }, null))            // Lusaka by default
  assert.ok(!inBox({ lat: -12.8, lon: 28.2 }, null))           // Ndola is outside it
  assert.ok(hasKind({ office: 'company;insurance' }, 'office=insurance'))
})

test('the same business as a way and as an area is one business; unnamed ones are dropped', () => {
  const els = parseFeatures(SEQ)
  assert.deepEqual(els.map((e) => `${e.type}/${e.id}`).sort(), ['node/1', 'node/5', 'relation/20', 'way/10'])
})

test('a profile gets its kinds inside its area, in the same shape as the map search', () => {
  const rows = rowsFor({ name: 'Offices', area: 'Lusaka', bbox: null, kinds: ['office=insurance', 'amenity=bank', 'bad kind'] }, parseFeatures(SEQ))
  assert.deepEqual(rows.map((r) => r.osm_ref), ['node/1', 'way/10'])   // Ndola outside; disused Multi Ltd dropped
  const m = rows[0]
  assert.equal(m.website, 'https://madison.co.zm')
  assert.equal(m.industry, 'office=insurance')
  assert.ok(m.facts.every((f) => f.url === 'https://www.openstreetmap.org/node/1'))
  const ndola = rowsFor({ area: 'Ndola', bbox: [-13.05, 28.5 - 0.5, -12.7, 28.8], kinds: ['office=insurance'] }, parseFeatures(SEQ))
  assert.deepEqual(ndola.map((r) => r.osm_ref), ['node/5'])
})

let osmium = true
try { execFileSync('osmium', ['--version'], { stdio: 'ignore' }) } catch { osmium = false }
test('with the real osmium tool: filter, export and pick out businesses', { skip: !osmium && 'osmium not installed here' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'osmt-'))
  writeFileSync(join(dir, 't.osm'), `<?xml version='1.0' encoding='UTF-8'?><osm version="0.6" generator="t">
 <node id="1" lat="-15.41" lon="28.28" version="1"><tag k="office" v="insurance"/><tag k="name" v="Madison Insurance"/></node>
 <node id="2" lat="-15.40" lon="28.30" version="1"/><node id="3" lat="-15.40" lon="28.31" version="1"/><node id="4" lat="-15.39" lon="28.31" version="1"/>
 <node id="9" lat="-15.41" lon="28.29" version="1"><tag k="shop" v="car"/><tag k="name" v="Not wanted"/></node>
 <way id="10" version="1"><nd ref="2"/><nd ref="3"/><nd ref="4"/><nd ref="2"/><tag k="building" v="yes"/><tag k="amenity" v="bank"/><tag k="name" v="Zanaco Cairo Road"/></way></osm>`)
  execFileSync('osmium', ['cat', join(dir, 't.osm'), '-o', join(dir, 't.pbf'), '--overwrite'])
  execFileSync('osmium', ['tags-filter', join(dir, 't.pbf'), 'nwr/office=insurance', 'nwr/amenity=bank', '-o', join(dir, 'f.pbf'), '--overwrite'])
  execFileSync('osmium', ['export', join(dir, 'f.pbf'), '-f', 'geojsonseq', '--add-unique-id=type_id', '-o', join(dir, 'f.seq'), '--overwrite'])
  const rows = rowsFor({ area: 'Lusaka', kinds: ['office=insurance', 'amenity=bank'] }, parseFeatures(readFileSync(join(dir, 'f.seq'), 'utf8')))
  assert.deepEqual(rows.map((r) => [r.osm_ref, r.name]), [['node/1', 'Madison Insurance'], ['way/10', 'Zanaco Cairo Road']])
})

test('the GitHub workflow runs weekly, holds one narrow secret, and nothing else', () => {
  const y = readFileSync(new URL('../.github/workflows/osm-zambia.yml', import.meta.url), 'utf8')
  assert.match(y, /cron: '23 2 \* \* 1'/)
  assert.match(y, /workflow_dispatch/)
  assert.match(y, /download\.geofabrik\.de\/africa\/zambia-latest\.osm\.pbf/)
  assert.match(y, /OSM_INGEST_KEY: \$\{\{ secrets\.OSM_INGEST_KEY \}\}/)
  assert.doesNotMatch(y, /SERVICE_ROLE|SUPABASE/)
  assert.match(y, /permissions:\s+contents: read/)
})

// ---- The ingest door ---------------------------------------------------------
test('the ingest door: no key, wrong key, profiles, and a batch', async () => {
  const { default: ingest } = await import('../netlify/functions/osm-ingest.js')
  process.env.VITE_SUPABASE_URL = 'https://db.test'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'svc'
  const seen = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null
    seen.push([url.replace('https://db.test/rest/v1/', ''), body])
    const out = url.endsWith('osm_ingest_ok') ? body.p_key === 'zmosm_' + 'a'.repeat(64)
      : url.endsWith('osm_extract_profiles') ? [{ id: 'p1' }]
        : { new: 2, run: 'r1' }
    return new Response(JSON.stringify(out), { status: 200 })
  }
  try {
    const key = 'zmosm_' + 'a'.repeat(64)
    assert.equal((await ingest(new Request('https://x/api/osm-ingest'))).status, 401)
    assert.equal((await ingest(new Request('https://x/api/osm-ingest', { headers: { authorization: 'Bearer zmosm_' + 'b'.repeat(64) } }))).status, 403)
    const g = await ingest(new Request('https://x/api/osm-ingest', { headers: { authorization: `Bearer ${key}` } }))
    assert.deepEqual(await g.json(), { profiles: [{ id: 'p1' }] })
    const bad = await ingest(new Request('https://x/api/osm-ingest', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ profile: 'nope', rows: [] }) }))
    assert.equal(bad.status, 400)
    const prof = '11111111-1111-4111-8111-111111111111'
    const p = await ingest(new Request('https://x/api/osm-ingest', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ profile: prof, rows: Array(250).fill({ name: 'x' }), run: 'not-a-uuid' }) }))
    assert.deepEqual(await p.json(), { new: 2, run: 'r1' })
    const save = seen.find(([u]) => u === 'rpc/osm_extract_save')[1]
    assert.equal(save.p_rows.length, 200)
    assert.equal(save.p_run, null)
  } finally { globalThis.fetch = real }
})

test('the Meta job waits quietly until connected', async () => {
  delete process.env.META_ACCESS_TOKEN
  const { runSeoJob } = await import('../netlify/seo-jobs.js')
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => { calls.push([url, init?.body]); return new Response('null', { status: 200 }) }
  try {
    const r = await runSeoJob({ base: 'https://db.test', service: 'svc', key: 'meta_sync' })
    assert.equal(r.status, 'skipped')
    assert.ok(calls.some(([u, b]) => u.endsWith('rpc/set_source_state') && /needs_credentials/.test(b)))
    assert.ok(!calls.some(([u]) => /graph\.facebook\.com/.test(u)))
  } finally { globalThis.fetch = real }
})
