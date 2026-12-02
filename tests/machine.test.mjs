import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { vetPerson, vetBusiness, vetSite, findPeople, runAbmStep } from '../netlify/abm-core.js'
import { linksHtml } from '../netlify/edge-functions/seo.js'
import { briefInstructions, briefTitle } from '../src/lib/contentBrief.js'
import { costPerPaid } from '../src/lib/machine.js'
import { ORDER } from '../netlify/functions/seo-tick.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const flat = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '')
const sql = read('supabase/migrations/20261201g_machine_complete_REVIEW.sql')

test('decision-makers: kept only when the page names the person in the role', () => {
  const page = flat('Our team. Grace Banda, Human Resources Manager. John Phiri joined us in 2019.')
  assert.deepEqual(vetPerson({ name: 'Grace Banda', role: 'Human Resources Manager', quote: 'Grace Banda, Human Resources Manager' }, page, 'https://x.zm/team'),
    { name: 'Grace Banda', role: 'Human Resources Manager', url: 'https://x.zm/team', quote: 'Grace Banda, Human Resources Manager' })
  assert.equal(vetPerson({ name: 'John Phiri', role: 'Managing Director', quote: 'John Phiri joined us in 2019' }, page, 'u'), null, 'role not in the quote')
  assert.equal(vetPerson({ name: 'Mary Zulu', role: 'Office Manager', quote: 'Mary Zulu, Office Manager' }, page, 'u'), null, 'not on the page')
  assert.equal(vetPerson({ name: 'Grace', role: 'Manager', quote: 'Grace Banda, Human Resources Manager' }, page, 'u'), null, 'one name is not enough')
  assert.equal(vetPerson({ name: 'info@x.zm', role: 'Manager', quote: 'info@x.zm Manager' }, flat('info@x.zm Manager'), 'u'), null)
})

test('company websites: people named on their own pages come back with the facts', () => {
  const pages = [{ url: 'https://zed.example/team', text: 'Leadership: Grace Banda, HR Manager. Peter Mwale, Finance Director. Testimonial: "great!" said Ann Tembo, customer.' }]
  const v = vetSite({ facts: [], staff_quote: null, public_phone: null, public_email: null, people: [
    { name: 'Grace Banda', role: 'HR Manager', quote: 'Grace Banda, HR Manager' },
    { name: 'Peter Mwale', role: 'Finance Director', quote: 'Peter Mwale, Finance Director' },
    { name: 'Made Up', role: 'CEO', quote: 'Made Up, CEO' },
  ] }, pages, 'lunch')
  assert.deepEqual(v.people.map((p) => p.name), ['Grace Banda', 'Peter Mwale'])
  assert.equal(v.people[0].url, 'https://zed.example/team')
})

test('businesses from the web: the listing must be real and the website must name them', async () => {
  const pages = {
    'https://dir.example/insurers': { url: 'https://dir.example/insurers', text: 'Insurance companies in Lusaka: Madison Insurance, Plot 1 Cairo Road, Lusaka. Zambia State Insurance.' },
    'https://madison.example/': { url: 'https://madison.example/', text: 'Welcome to Madison Insurance' },
    'https://other.example/': { url: 'https://other.example/', text: 'A different company' },
  }
  const load = async (u) => pages[u] || null
  const ok = await vetBusiness({ name: 'Madison Insurance', website: 'https://madison.example/', source_url: 'https://dir.example/insurers', quote: 'Madison Insurance', address: 'Plot 1 Cairo Road, Lusaka' }, new Set(), { area: 'Lusaka' }, 'office=insurance', load)
  assert.equal(ok.item.website, 'https://madison.example/')
  assert.equal(ok.item.facts[0].url, 'https://dir.example/insurers')
  assert.ok(ok.item.facts.some((f) => f.kind === 'in_area'))
  const wrongSite = await vetBusiness({ name: 'Zambia State Insurance', website: 'https://other.example/', source_url: 'https://dir.example/insurers', quote: 'Zambia State Insurance', address: null }, new Set(), { area: 'Lusaka' }, 'office=insurance', load)
  assert.equal(wrongSite.item.website, null, 'a website that does not name them is not kept')
  const invented = await vetBusiness({ name: 'Ghost Ltd', website: null, source_url: 'https://nowhere.example/x', quote: 'Ghost Ltd', address: null }, new Set(), { area: 'Lusaka' }, 'office=company', load)
  assert.equal(invented.drop, 'unverified_link')
  const searched = await vetBusiness({ name: 'Ghost Ltd', website: null, source_url: 'https://nowhere.example/x', quote: 'Ghost Ltd', address: null }, new Set(['nowhere.example/x']), { area: 'Lusaka' }, 'office=company', load)
  assert.ok(searched.item, 'a link the search itself returned is accepted')
})

test('decision-maker search: the page is opened, must be about the company and name them in the role', async () => {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.openai.com')) {
      const body = JSON.parse(init.body)
      assert.match(body.instructions, /Never guess/)
      assert.equal(body.tools[0].type, 'web_search')
      assert.ok(body.max_tool_calls >= 1)
      return new Response(JSON.stringify({ output_text: JSON.stringify({ people: [
        { name: 'Grace Banda', role: 'HR Manager', source_url: 'https://acme.example/news', quote: 'Grace Banda, HR Manager at Acme Insurance' },
        { name: 'Bob Lungu', role: 'CEO', source_url: 'https://elsewhere.example/', quote: 'Bob Lungu, CEO' },
      ] }), usage: { input_tokens: 1000, output_tokens: 100 }, output: [{ type: 'web_search_call', action: { sources: [] } }] }), { status: 200 })
    }
    if (String(url) === 'https://acme.example/news') return new Response('<p>Acme Insurance welcomes Grace Banda, HR Manager at Acme Insurance.</p>', { status: 200, headers: { 'content-type': 'text/html' } })
    if (String(url) === 'https://elsewhere.example/') return new Response('<p>Bob Lungu, CEO of another firm</p>', { status: 200, headers: { 'content-type': 'text/html' } })
    return new Response('no', { status: 404 })
  }
  try {
    const r = await findPeople('k', { name: 'Acme Insurance', website: 'https://acme.example/', area: 'Lusaka' }, ['HR Manager'])
    assert.deepEqual(r.people.map((p) => p.name), ['Grace Banda'])
    assert.ok(r.cost > 0)
  } finally { globalThis.fetch = real }
})

test('ABM steps: web search and decision-makers save through their own functions; no key, no spend', async () => {
  const calls = []
  const rest = async (b, k, path, body) => { calls.push([path, body]); return { ok: true } }
  await runAbmStep({ base: 'b', service: 's', apiKey: null, claim: { run: 'r1', step: 'abm_people', profile: {}, todo: [] }, rest })
  await runAbmStep({ base: 'b', service: 's', apiKey: null, claim: { run: 'r2', step: 'abm_web', kind: 'office=it', profile: {} }, rest })
  assert.equal(calls[0][0], 'rpc/abm_save_people')
  assert.equal(calls[0][1].p_error, 'OPENAI_API_KEY not set')
  assert.equal(calls[1][0], 'rpc/abm_save')
  assert.equal(calls[1][1].p_cost, 0)
})

test('one monthly limit for every engine that spends', () => {
  // ABM web and people steps reserve money under the same lock and limit as lead discovery and backlinks
  assert.match(sql, /reserve := case p_step when 'company_site' then 0\.01 when 'abm_web' then s\.reserve_usd when 'abm_people' then s\.reserve_usd \* jsonb_array_length\(todo\)/)
  assert.match(sql, /perform pg_advisory_xact_lock\(hashtext\('discovery_spend'\)\);\n  select \* into s from discovery_settings/)
  assert.match(sql, /if discovery_spent\(null\) \+ reserve > s\.monthly_budget_usd then return jsonb_build_object\('ok', false, 'why', 'The monthly spending limit is reached\.'\)/)
  assert.match(read('supabase/migrations/20261201f_seo_engine_REVIEW.sql'), /backlink_claim[\s\S]*discovery_spent\(null\) \+ reserve > s\.monthly_budget_usd/)
  // content briefs, attribution, the briefing and page checks cost nothing
  assert.doesNotMatch(sql.slice(sql.indexOf('-- 5. Content opportunities and SEO briefs'), sql.indexOf('-- 3. The daily briefing')), /openai|discovery_runs \(/i)
})

test('attribution: evidence only, best evidence first, earnings hidden from marketing', () => {
  const src = sql.slice(sql.indexOf('create or replace function public.acq_source'), sql.indexOf('-- Rebuild attribution'))
  const order = ['1. a tracked link', '2. a lead linked', '3. the same phone', '4. how the visitor first arrived'].map((s) => src.indexOf(s))
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])))
  assert.match(sql, /can_see_earnings\(\) returns boolean[\s\S]*role::text in \('founder', 'finance'\)/)
  assert.match(sql, /'earnings', case when money then/)
  assert.match(sql, /revoke all on public\.acq_links, public\.acq_touches, public\.order_touches, public\.acq_conversions from anon, authenticated/)
  assert.match(sql, /created_at > now\(\) - interval '30 minutes'/, 'an order can be claimed only right after it was placed')
  assert.match(read('src/pages/public/Checkout.jsx'), /orderTouch\(data\.order_number\)/)
  assert.match(read('src/lib/traffic.js'), /acq_touch/)
})

test('messages carry a tracked link; nothing is sent automatically', () => {
  assert.match(sql, /create trigger trg_discovery_via before insert or update of draft on public\.buying_opportunities/)
  assert.match(sql, /create trigger trg_abm_via before insert or update of draft on public\.business_accounts/)
  assert.doesNotMatch(sql, /queue_email\([^)]*abm_outreach/)
})

test('briefing: daily at 06:00 Lusaka, emailed to founders, runs from the server tick', () => {
  assert.match(sql, /\('daily_briefing', 'Daily briefing', 1440\)/)
  assert.match(sql, /make_interval\(hours => coalesce\(s\.briefing_hour, 6\)\)\) at time zone 'Africa\/Lusaka'/)
  assert.match(sql, /where role::text = 'founder' and email is not null/)
  assert.match(sql, /begin sqlj := run_sql_jobs\(\); exception/)
  assert.match(read('netlify/functions/alert-tick.js'), /rpc\/run_growth_jobs/)
  assert.match(sql, /NOT RUNNING ON ITS OWN/)
})

test('new listings are checked at once, and fetched like Google within the hour', () => {
  assert.match(sql, /create trigger trg_seo_on_publish after insert or update on public\.products/)
  assert.match(sql, /exception when others then return null;   -- a check must never stop a product being saved/)
  assert.equal(ORDER[0], 'seo_new_pages')
  assert.match(read('netlify/seo-jobs.js'), /rpc\/seo_queue_take/)
})

test('internal links in the first HTML: same-site paths only, escaped', () => {
  const html = linksHtml([{ url: '/cars/toyota', label: 'Toyota <cars>' }, { url: 'https://evil.example', label: 'x' }, { url: '/p/a', label: '' }])
  assert.match(html, /<a href="https:\/\/zamarket\.shop\/cars\/toyota">Toyota &lt;cars&gt;<\/a>/)
  assert.doesNotMatch(html, /evil/)
  assert.equal(linksHtml([]), '')
  const edge = read('netlify/edge-functions/seo.js')
  assert.match(edge, /rpcLinks\(base, key, 'page_links', p\.slug\)/)
  assert.match(edge, /rpcLinks\(base, key, 'article_links', post\.slug\)/)
})

test('content briefs become writer instructions without inventing prices', () => {
  const b = { keyword: 'honda fit for sale in zambia', outline: ['Who it suits', 'What to check'], questions: ['is the honda fit good'], internal_links: [{ url: 'https://zamarket.shop/find/car', anchor: 'Find my car' }], our_stock: { live_listings: 0 }, rules: ['No invented reviews'], title_options: ['Buying a Honda Fit in Zambia'] }
  const t = briefInstructions(b)
  assert.match(t, /1\. Who it suits/)
  assert.match(t, /Find my car: https:\/\/zamarket\.shop\/find\/car/)
  assert.match(t, /do not mention prices from ZaMarket/)
  assert.ok(t.length < 4000)
  assert.equal(briefTitle(b, 'x'), 'Buying a Honda Fit in Zambia')
  assert.equal(briefInstructions(null), '')
  assert.match(briefInstructions({ ...b, our_stock: { live_listings: 2, lowest: 90000, highest: 120000 } }), /never as market prices/)
})

test('cost per paid sale', () => {
  assert.equal(costPerPaid(1.5, 3), 0.5)
  assert.equal(costPerPaid(1, 0), null)
})

test('SQL 50 in the paste-in file, and the screen is wired', () => {
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 50 of 56 — 20261201g_machine_complete_REVIEW\.sql/)
  assert.match(read('src/pages/marketing/MarketingHub.jsx'), /briefing: Briefing/)
})
