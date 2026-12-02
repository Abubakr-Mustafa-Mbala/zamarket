// Tests for the repairs after the first live production tests (SQL 51).
// These are automated tests with simulated OpenAI, Overpass, Google and
// website answers: they show the code does the right thing with each kind of
// answer, not that the real services answer that way. Live results come from
// running the acceptance tests in production.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { ask, readAnswer, salvage, searchBuyers, outcomeOf, onTarget, costBasis, runCampaign, _resetUnsupported, troubleText } from '../netlify/discovery-core.js'
import { osmFind, findBusinesses, runAbmStep } from '../netlify/abm-core.js'
import { auditHtml, pageType, submitLinkOn, findProspects } from '../netlify/seo-core.js'
import { nextProspectQuery, INLINE } from '../netlify/seo-jobs.js'
import { sign, verify, dispatch, runTask } from '../netlify/worker.js'
import { diagLine, runSummary } from '../src/lib/machine.js'
import edge from '../netlify/edge-functions/seo.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const sql = read('supabase/migrations/20261201h_live_repairs_REVIEW.sql')
const answer = (key, list, extra = {}) => ({ output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://forum.example.zm/t/1' }] } }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ [key]: list }) }] }], usage: { input_tokens: 20000, output_tokens: 800 }, model: 'gpt-6-luna', ...extra })

test('"Unusable AI answer": a cut-off answer keeps its complete items and says what happened', () => {
  const cut = '{"posts": [{"url":"https://a.zm/1","quote":"Looking for a Fortuner"}, {"url":"https://a.zm/2","quote":"wh'
  assert.equal(salvage(cut, 'posts').length, 1)
  const r = readAnswer({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'message', content: [{ type: 'output_text', text: cut }] }] }, 'posts')
  assert.equal(r.outcome, 'partial')
  assert.equal(r.list.length, 1)
  assert.equal(readAnswer({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'reasoning' }] }, 'posts').outcome, 'cut_off')
  assert.equal(readAnswer({ output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }, 'posts').outcome, 'refused')
  assert.equal(readAnswer({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"other": []}' }] }] }, 'posts').outcome, 'parse_failed')
  assert.match(troubleText('cut_off', 'max_output_tokens'), /cut off.*max_output_tokens/)
})

test('costs: searches capped, low depth, low reasoning; a setting the model refuses is dropped (400s are not billed)', async () => {
  _resetUnsupported()
  const bodies = []
  globalThis.fetch = async (url, init) => {
    const b = JSON.parse(init.body); bodies.push(b)
    if (b.reasoning) return new Response(JSON.stringify({ error: { message: 'Unsupported parameter: reasoning.effort', param: 'reasoning' } }), { status: 400 })
    return new Response(JSON.stringify(answer('posts', [])), { status: 200 })
  }
  const r = await ask('k', { tools: [{ type: 'web_search' }], input: 'x' }, 5000)
  assert.ok(r.data)
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0].max_tool_calls, 2)
  assert.equal(bodies[0].tools[0].search_context_size, 'low')
  assert.deepEqual(bodies[0].reasoning, { effort: 'low' })
  assert.equal(bodies[1].reasoning, undefined, 'retried without the refused setting')
  _resetUnsupported()
})

test('a timeout never throws or leaves a run "running": it comes back as a timeout, counted at the reservation', async () => {
  globalThis.fetch = async () => { const e = new Error('The operation was aborted due to timeout'); e.name = 'TimeoutError'; throw e }
  const r = await ask('k', { input: 'x' }, 1000)
  assert.equal(r.timeout, true)
  const found = await searchBuyers('k', { category: 'car', keywords: ['Toyota Fortuner'] }, 'Fortuner wanted')
  assert.equal(found.diag.outcome, 'timeout')
  assert.equal(costBasis(found), 'reserved')
})

test('lead discovery records raw counts and the reason for no results', async () => {
  const calls = []
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.openai.com')) {
      const b = JSON.parse(init.body)
      assert.match(b.instructions, /Only posts asking for: Toyota Fortuner/)
      assert.deepEqual(JSON.parse(b.input).already_known, ['https://forum.example.zm/old'])
      return new Response(JSON.stringify(answer('posts', [
        { url: 'https://forum.example.zm/t/1', posted_on: null, quote: 'Looking for a Land Rover Discovery in Lusaka', role: 'buyer', wants: 'Land Rover', kind: 'car', make: 'Land Rover', model: 'Discovery', budget_zmw: null, location: null, timeframe: 'unknown', contact_public: null },
      ])), { status: 200 })
    }
    if (String(url) === 'https://forum.example.zm/t/1') return new Response('Looking for a Land Rover Discovery in Lusaka', { status: 200 })
    if (String(url).includes('/rest/v1/rpc/')) { calls.push([String(url).split('/rpc/')[1], JSON.parse(init.body)]); return new Response(JSON.stringify({ saved: 0 }), { status: 200 }) }
    return new Response('no', { status: 404 })
  }
  const out = await runCampaign({ base: 'https://db', service: 's', apiKey: 'k', claim: { run: 'r1', query: 'Fortuner wanted', campaign: { category: 'car', keywords: ['Toyota Fortuner'] } }, known: ['https://forum.example.zm/old'] })
  assert.equal(out.outcome, 'all_rejected')
  const note = calls.find((c) => c[0] === 'run_note')[1]
  assert.equal(note.p_outcome, 'all_rejected')
  assert.deepEqual(note.p_diag.why, { off_target: 1 }, 'a Land Rover post is dropped from a Fortuner campaign')
  assert.equal(note.p_diag.searches, 1)
  assert.equal(note.p_diag.sources, 1)
  assert.equal(note.p_diag.candidates, 1)
  assert.equal(note.p_basis, 'usage')
  assert.match(diagLine(note.p_diag), /1 search .*1 pages returned · 1 candidates · 0 kept/)
})

test('outcomes distinguish no search results, no qualified buyers, rejections, failures', () => {
  assert.equal(outcomeOf({ diag: { sources: 0 } }, 0, 0), 'no_search_results')
  assert.equal(outcomeOf({ diag: { sources: 12 } }, 0, 0), 'no_candidates')
  assert.equal(outcomeOf({ diag: { sources: 12 } }, 3, 0), 'all_rejected')
  assert.equal(outcomeOf({ diag: { sources: 12, answer: 'ok' } }, 3, 1), 'ok')
  assert.equal(outcomeOf({ error: 'x', diag: { outcome: 'timeout' } }, 0, 0), 'timeout')
  assert.equal(onTarget({ evidence: 'Need a Fortuner 2.8' }, { keywords: ['Toyota Fortuner'] }), true)
  assert.equal(onTarget({ evidence: 'Need a Jaguar' }, { keywords: ['Toyota Fortuner'] }), false)
  assert.equal(onTarget({ evidence: 'Anything' }, { keywords: [] }), true)
  assert.match(runSummary({ status: 'ok', outcome: 'no_candidates', saved: 0, cost_usd: 0.02 }), /nobody in them was asking to buy/)
})

test('OpenStreetMap: a busy server (502) is retried on the next server; every attempt is recorded', async () => {
  const seen = []
  globalThis.fetch = async (url) => {
    seen.push(new URL(url).hostname)
    if (seen.length === 1) return new Response('Bad gateway', { status: 502 })
    return new Response(JSON.stringify({ elements: [{ type: 'node', id: 1, tags: { name: 'Acme Insurance', office: 'insurance' } }] }), { status: 200 })
  }
  const r = await osmFind('office=insurance', null, 'Lusaka', { wait: 1 })
  assert.equal(r.items.length, 1)
  assert.deepEqual(r.tried.map((t) => t.status), [502, 200])
  assert.notEqual(seen[0], seen[1])
  let n = 0
  globalThis.fetch = async () => { n += 1; return new Response('busy', { status: 504 }) }
  const busy = await osmFind('office=company', null, 'Lusaka', { wait: 1 })
  assert.equal(busy.items.length, 0)
  assert.equal(n, 2, 'never more than two attempts per run')
  assert.match(busy.error, /OpenStreetMap unavailable: .*504.*504.*pause for 12 hours/)
})

test('ABM web search skips businesses already known, and records why nothing was kept', async () => {
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.openai.com')) {
      assert.deepEqual(JSON.parse(JSON.parse(init.body).input).already_known, ['Madison Insurance'])
      return new Response(JSON.stringify(answer('businesses', [{ name: 'Madison Insurance', website: null, source_url: 'https://dir.zm/x', quote: 'Madison', address: null }])), { status: 200 })
    }
    return new Response('no', { status: 404 })
  }
  const r = await findBusinesses('k', { area: 'Lusaka' }, 'office=insurance', 5000, ['Madison Insurance'])
  assert.equal(r.items.length, 0)
  assert.equal(r.diag.already_known, 1)
  assert.equal(r.diag.outcome, 'all_rejected')
})

test('ABM: every step records its outcome; the map is free', async () => {
  const calls = []
  globalThis.fetch = async () => new Response(JSON.stringify({ elements: [] }), { status: 200 })
  const rest = async (b, k, path, body) => { calls.push([path, body]); return { new: 0 } }
  const out = await runAbmStep({ base: 'b', service: 's', apiKey: 'k', claim: { run: 'r', step: 'osm', kind: 'office=it', profile: { area: 'Lusaka' } }, rest })
  assert.equal(out.outcome, 'no_search_results')
  assert.equal(calls[0][0], 'rpc/abm_save')
})

test('the worker: only signed, recent tasks run; a retry of a closed run never pays twice', async () => {
  const task = { kind: 'discovery', claim: { run: 'r1', campaign: {} }, at: Date.now() }
  const sig = sign(task, 'secret')
  assert.equal(verify(task, sig, 'secret'), true)
  assert.equal(verify({ ...task, claim: { run: 'r2' } }, sig, 'secret'), false)
  assert.equal(verify(task, sig, 'other'), false)
  assert.equal(verify(task, sig, 'secret', Date.now() + 11 * 60 * 1000), false)
  let openai = 0
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://api.openai.com')) openai += 1
    if (String(url).includes('discovery_runs?id=eq.r1')) return new Response(JSON.stringify([{ status: 'ok' }]), { status: 200 })
    return new Response('[]', { status: 200 })
  }
  const r = await runTask(task, { VITE_SUPABASE_URL: 'https://db', SUPABASE_SERVICE_ROLE_KEY: 's', OPENAI_API_KEY: 'k' })
  assert.equal(r.skipped, 'run already closed')
  assert.equal(openai, 0)
})

test('the schedule and Run now hand paid work to the background function', async () => {
  let hit = null
  await dispatch({ kind: 'seo_job', key: 'gsc_sync' }, { base: 'https://zamarket.shop', fetcher: async (url, init) => { hit = { url, body: JSON.parse(init.body) }; return new Response('', { status: 202 }) } })
  assert.equal(hit.url, 'https://zamarket.shop/.netlify/functions/machine-worker-background')
  assert.ok(hit.body.sig && hit.body.task.at)
  await assert.rejects(dispatch({ kind: 'x' }, { fetcher: async () => new Response('', { status: 500 }) }), /did not start/)
  for (const f of ['netlify/functions/discover-tick.js', 'netlify/functions/abm-tick.js', 'netlify/functions/seo-tick.js', 'netlify/functions/discover.js']) {
    const src = read(f)
    assert.match(src, /dispatch\(/, f)
    assert.doesNotMatch(src, /runCampaign\(|runAbmStep\(|findProspects\(/, `${f} must not do paid work itself`)
  }
  assert.deepEqual([...INLINE], ['seo_suggest'])
})

test('backlinks: how to get the link, verified on the page; phrases rotate', () => {
  const html = '<a href="/contact">Contact</a> <a href="/add-listing">Add your business</a>'
  assert.deepEqual(submitLinkOn(html, 'https://dir.zm/'), { url: 'https://dir.zm/add-listing', text: 'Add your business' })
  assert.equal(submitLinkOn('<a href="/news">News</a>', 'https://dir.zm/'), null)
  const now = Date.parse('2026-12-01T12:00:00Z')
  const recent = [{ query: 'Zambia online business directory add your business listing', started_at: '2026-12-01T10:00:00Z' }, { query: 'Lusaka business directory list your company', started_at: '2026-12-01T11:00:00Z' }]
  const q = nextProspectQuery(recent, now)
  assert.ok(!recent.some((r) => r.query === q), 'never the phrase tried this morning')
})

test('backlink search: a cut-off answer is not "unusable" and costs are recorded', async () => {
  const cut = '{"sites":[{"url":"https://dir.example.zm/add","site_name":"Zed","category":"directory","why":"Lists shops","quote":"Add your business","contact":null},{"url":"https://x'
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://api.openai.com')) return new Response(JSON.stringify({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://dir.example.zm/add' }] } }, { type: 'message', content: [{ type: 'output_text', text: cut }] }], usage: { input_tokens: 9000, output_tokens: 5000 } }), { status: 200 })
    if (String(url) === 'https://dir.example.zm/add') return new Response('<p>Add your business. Lusaka.</p><a href="/submit">List your company</a>', { status: 200 })
    return new Response('no', { status: 404 })
  }
  return findProspects('k', 'q').then((r) => {
    assert.equal(r.error, undefined)
    assert.equal(r.sites.length, 1)
    assert.equal(r.sites[0].submit_url, 'https://dir.example.zm/submit')
    assert.equal(r.diag.answer, 'partial')
    assert.ok(r.cost > 0)
  })
})

test('page check knows page types: no Product data asked of Find my car; articles and listings checked for theirs', () => {
  assert.equal(pageType('https://zamarket.shop/find/car'), 'request_form')
  assert.equal(pageType('https://zamarket.shop/cars/suv-for-sale-in-zambia'), 'landing')
  assert.equal(pageType('https://zamarket.shop/blog/buying-a-car'), 'article')
  assert.equal(pageType('https://zamarket.shop/bags/test-bag'), 'listing')
  assert.equal(pageType('https://zamarket.shop/bags'), 'store')
  const head = (t) => `<title>${t}</title><meta name="description" content="${'A description that is long enough to be useful for people searching. '.repeat(1)}"><link rel="canonical" href="URL">`
  const page = (url, body, ld = '') => auditHtml(url, 200, `<html><head>${head('Tell us the car you want | ZaMarket').replace('URL', url)}${ld}</head><body><main class="seo-fallback">${body}</main></body></html>`)
  const find = page('https://zamarket.shop/find/car', '<h1>Find my car</h1><p>Tell us the car you want and your budget and we let you know.</p>')
  assert.deepEqual(find.issues.map((i) => i.kind), [])
  const article = page('https://zamarket.shop/blog/x', `<h1>Guide</h1><p>${'word '.repeat(200)}</p>`)
  assert.ok(article.issues.some((i) => i.kind === 'no_structured_data' && /Article/.test(i.detail)))
  const listing = page('https://zamarket.shop/p/kettle', '<h1>Kettle</h1><p>A stainless electric kettle with enough plain words in it to pass the check for a listing page here.</p><a href="/buy/kitchen">Kitchen</a>', '<script type="application/ld+json">{"@type":"Product"}</script>')
  assert.deepEqual(listing.issues.map((i) => i.kind), [])
})

test('internal links are in the first HTML of a product page (what search engines read)', async () => {
  globalThis.fetch = async (url) => {
    const u = String(url)
    if (u.includes('/rest/v1/public_products')) return new Response(JSON.stringify([{ name: 'Electric kettle 1.7L', description: 'A kettle', price: 350, images: ['https://x/k.jpg'], category: 'Kitchen', slug: 'kettle', status: 'published', offering_type: 'product', page: {} }]), { status: 200, headers: { 'content-type': 'application/json' } })
    if (u.includes('/rpc/page_links')) return new Response(JSON.stringify([{ url: '/buy/kitchen-in-lusaka', label: 'Kitchen in Lusaka', type: 'landing' }, { url: '/p/toaster', label: 'Toaster', type: 'product' }]), { status: 200, headers: { 'content-type': 'application/json' } })
    return new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } })
  }
  globalThis.Deno = { env: { get: (k) => ({ VITE_SUPABASE_URL: 'https://db.example', VITE_SUPABASE_ANON_KEY: 'anon' })[k] } }
  const shell = '<!doctype html><html><head><title>ZaMarket</title></head><body><div id="root"></div></body></html>'
  const res = await edge(new Request('https://zamarket.shop/p/kettle'), { next: async () => new Response(shell, { headers: { 'content-type': 'text/html' } }) })
  const html = await res.text()
  assert.match(html, /<a href="https:\/\/zamarket\.shop\/buy\/kitchen-in-lusaka">Kitchen in Lusaka<\/a>/)
  assert.match(html, /<a href="https:\/\/zamarket\.shop\/p\/toaster">Toaster<\/a>/)
  delete globalThis.Deno
})

test('SQL 51: the database errors seen live are fixed at the source', () => {
  // no UPDATE or DELETE without a WHERE at its own level (Supabase blocks them)
  const body = sql.replace(/--[^\n]*/g, '')
  const strip = (t) => { let d = 0; let o = ''; for (const c of t) { if (c === '(') d += 1; else if (c === ')') d -= 1; else if (d === 0) o += c } return o }
  for (const m of body.matchAll(/(?<![a-z_])(update|delete\s+from)\s+(public\.)?[a-z_]+(\s+[a-z]+)?\s+(set\b|where\b|;)/gi)) {
    const before = body.slice(Math.max(0, m.index - 15), m.index)
    if (/(do|for|of|on|before|after|or)\s*$/i.test(before)) continue
    let depth = 0; let i = m.index
    for (; i < body.length; i++) { const c = body[i]; if (c === '(') depth += 1; else if (c === ')') { if (depth === 0) break; depth -= 1 } else if (c === ';' && depth === 0) break }
    assert.match(strip(body.slice(m.index, i)), /\bwhere\b/i, body.slice(m.index, m.index + 80))
  }
  assert.match(sql, /where k\.status <> 'ignored';/)
  assert.match(sql, /group by d, pg, q\n  on conflict \(day, page, query\)/)
  assert.match(sql, /where length\(k\) > 2 group by k\n  on conflict \(phrase_key\)/)
  assert.match(sql, /if c\.category = 'car' and coalesce\(array_length\(c\.keywords, 1\), 0\) = 0 then/)
  assert.match(sql, /reserve := s\.reserve_read_usd; end if;/)
  assert.match(sql, /'company_site' then s\.reserve_read_usd \* jsonb_array_length\(todo\)/)
  assert.match(sql, /round\(coalesce\(web, 0\) \* 1\.25, 4\)/)
  assert.match(sql, /and lower\(trim\(p\.keyword\)\) = c\.keyword;/, 'only a published article for exactly the phrase marks an idea written')
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 51 of 56 — 20261201h_live_repairs_REVIEW\.sql/)
})
