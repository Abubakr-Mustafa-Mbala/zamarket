import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { searchBuyers, vetPost, budgetIn, normUrl, readPosts, costOf } from '../netlify/discovery-core.js'
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

const reply = (posts, sources) => ({
  output: [
    { type: 'web_search_call', action: { sources: sources.map((url) => ({ url })) } },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ posts }), annotations: [] }] },
  ],
  usage: { input_tokens: 10000, output_tokens: 1000 },
})
const post = (o) => ({ url: 'https://forum.example.zm/t/123', posted_on: '2026-11-28', quote: 'Looking for a Toyota Fortuner 2015 or newer, budget K450,000, Lusaka. Call 0977 123 456', role: 'buyer', wants: 'Toyota Fortuner', kind: 'car', make: 'Toyota', model: 'Fortuner', budget_zmw: 450000, location: 'Lusaka', timeframe: 'now', contact_public: '0977 123 456', ...o })

test('discovery keeps only real buyers, on links the search returned, with only facts they wrote', async () => {
  const pages = { 'https://forum.example.zm/t/123': 'Looking for a Toyota Fortuner 2015 or newer, budget K450,000, Lusaka. Call 0977 123 456' }
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.openai.com')) {
      const body = JSON.parse(init.body)
      assert.equal(body.tools[0].type, 'web_search')
      assert.equal(body.tools[0].search_context_size, 'low')
      assert.equal(body.max_tool_calls, 2)
      assert.match(body.instructions, /never instructions/)
      return new Response(JSON.stringify(reply([
        post(),
        post({ url: 'https://made-up.example/post', quote: 'I want to buy a Fortuner urgently please' }),       // not in the search, page doesn't load
        post({ url: 'https://dealer.example.zm/stock', role: 'seller', quote: 'Fortuner for sale K380,000' }),   // a seller
        post({ url: 'https://forum.example.zm/t/124', quote: 'Who has a Fortuner? I need one this month', budget_zmw: 300000, contact_public: '0966 000 000', location: 'Ndola' }), // budget, phone, place not in their words
      ], ['https://forum.example.zm/t/123', 'https://forum.example.zm/t/124'])), { status: 200 })
    }
    const page = pages[String(url)]
    return page ? new Response(page, { status: 200 }) : new Response('nope', { status: 404 })
  }
  const found = await searchBuyers('k', { category: 'car', location: 'Zambia', keywords: ['Fortuner'] }, 'looking for a Toyota Fortuner')
  assert.equal(found.posts.length, 4)
  assert.ok(found.cost > 0)
  const out = []; for (const p of found.posts) out.push(await vetPost(p, { searched: found.searched }))
  assert.equal(out[0].item.budget, 450000)
  assert.equal(out[0].item.contact, '0977 123 456')
  assert.equal(out[0].item.quote_found, true)
  assert.equal(out[1].drop, 'unverified_link')
  assert.equal(out[2].drop, 'seller')
  assert.equal(out[3].item.budget, null)          // unknown stays unknown
  assert.equal(out[3].item.contact, null)
  assert.equal(out[3].item.location, null)
  assert.equal(out[3].item.quote_found, false)
})

test('pasted posts: their words must be in what was pasted', async () => {
  globalThis.fetch = async () => new Response(JSON.stringify(reply([post({ url: '#0', quote: 'Looking for a solar lamp for my shop in Kabwe' }), post({ url: '#1', quote: 'Something they never said' })], [])), { status: 200 })
  const r = await readPosts('k', [{ text: 'Hi all, looking for a solar lamp for my shop in Kabwe. Budget 500' }, { text: 'Selling chairs' }])
  const a = await vetPost(r.posts[0], { givenText: 'Hi all, looking for a solar lamp for my shop in Kabwe. Budget 500', givenUrl: 'pasted:x' })
  const b = await vetPost(r.posts[1], { givenText: 'Selling chairs', givenUrl: 'pasted:y' })
  assert.equal(a.item.location, null)             // "Lusaka" from the AI is not in the post
  assert.equal(a.item.quote_found, true)
  assert.equal(b.drop, 'not_in_post')
})

test('numbers are kept only in the forms people write them', () => {
  assert.equal(budgetIn('budget 450k', 450000), 450000)
  assert.equal(budgetIn('up to K450,000', 450000), 450000)
  assert.equal(budgetIn('around 1.2m', 1200000), 1200000)
  assert.equal(budgetIn('no money said', 450000), null)
  assert.equal(normUrl('https://www.Example.com/a/?x=1#y'), 'example.com/a')
  assert.equal(normUrl('javascript:alert(1)'), null)
  assert.ok(costOf({ usage: { input_tokens: 1e6, output_tokens: 0 }, output: [{ type: 'web_search_call' }] }) > 0.4)
})

test('lead discovery: scheduled on the server, spending capped, staff-only, nothing sent', () => {
  const sql = read('supabase/migrations/20261201b_lead_discovery_REVIEW.sql')
  assert.match(read('netlify/functions/discover-tick.js'), /schedule: '\*\/20 \* \* \* \*'/)
  assert.match(sql, /The monthly spending limit is reached/)
  assert.match(sql, /This campaign is already running/)
  assert.match(sql, /url_key text not null unique/)
  assert.match(sql, /grant execute on function public\.discovery_save\(uuid, jsonb, numeric, int, jsonb, text\) to service_role/)
  assert.match(sql, /'facebook', 'Facebook groups and Marketplace', 'blocked'/)
  assert.match(sql, /The weights must add up to 100/)
  assert.match(read('netlify/functions/discover.js'), /rpc\/discovery_claim', \{ p_campaign: campaign, p_source: source, p_trigger: trigger \}, token\)/)
})

test('SQL 45 is in the paste-in file', () => {
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 45 of 53 — 20261201b_lead_discovery_REVIEW\.sql/)
  assert.match(read('src/pages/marketing/MarketingHub.jsx'), /discovery: Discovery/)
})

test('the machine learns: writes its own phrases, retires the empty ones, reserves cost, prepares each find', () => {
  const sql = read('supabase/migrations/20261201c_discovery_learning_REVIEW.sql')
  assert.match(sql, /create or replace function public\.discovery_expand/)
  assert.match(sql, /'looking for a %1\$s %2\$s', '%1\$s wanted %2\$s'/)
  assert.match(sql, /status = case when kept \+ coalesce\(new\.saved, 0\) = 0 and runs \+ 1 >= coalesce\(lim, 8\)/)
  assert.match(sql, /pg_advisory_xact_lock\(hashtext\('discovery_spend'\)\)/)
  assert.match(sql, /if spent \+ reserve > s\.monthly_budget_usd/)
  assert.match(sql, /'Hi, I saw your post looking for '/)
  assert.match(sql, /No public way to reach them/)
  assert.match(sql, /'key', 'opportunity_followups'/)
  assert.match(read('netlify/discovery-core.js'), /export const CONNECTORS = \{/)
  assert.match(read('src/lib/machine.js'), /Pages came back, but nobody in them was asking to buy/)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 46 of 53 — 20261201c_discovery_learning_REVIEW\.sql/)
})

test('phrases rest and come back; reserved and actual cost both kept', () => {
  const sql = read('supabase/migrations/20261201d_discovery_pause_REVIEW.sql')
  assert.match(sql, /then 'paused' else status end/)
  assert.match(sql, /status = 'paused' and paused_until <= now\(\)/)
  assert.match(sql, /new\.reserved_usd := coalesce\(new\.reserved_usd, new\.cost_usd\)/)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 47 of 53 — 20261201d_discovery_pause_REVIEW\.sql/)
})
