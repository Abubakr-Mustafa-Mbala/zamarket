import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { auditHtml, todaysUrls, linkOnPage, gscToken, findProspects } from '../netlify/seo-core.js'
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('page check: finds what a search engine would miss', () => {
  const good = auditHtml('https://zamarket.shop/motors', 200, `<html><head><title>Cars and vehicles for sale in Zambia | ZaMarket Motors</title><meta name="description" content="Explore real car listings from sellers across Zambia, compare photographs and specifications, and enquire."><link rel="canonical" href="https://zamarket.shop/motors"><meta name="robots" content="index,follow"><script type="application/ld+json">{"@type":"ItemList"}</script></head><body><main class="seo-fallback"><h1>ZaMarket Motors</h1><p>${'word '.repeat(60)}</p><a href="https://zamarket.shop/cars/suv-for-sale-in-zambia">SUVs</a></main></body></html>`)
  assert.deepEqual(good.issues, [])
  const bad = auditHtml('https://zamarket.shop/bags/test-bag', 200, '<html><head><title>x</title><meta name="robots" content="noindex"><script type="application/ld+json">{broken</script></head><body></body></html>')
  const kinds = bad.issues.map((i) => i.kind)
  for (const k of ['short_title', 'no_description', 'no_canonical', 'noindex', 'broken_structured_data', 'no_structured_data', 'thin']) assert.ok(kinds.includes(k), k)
  assert.equal(auditHtml('https://zamarket.shop/x', 404, '').issues[0].kind, 'http_error')
})

test('the key pages are checked every day, the rest in turn', () => {
  const all = ['https://zamarket.shop/', 'https://zamarket.shop/motors', 'https://zamarket.shop/cars/toyota-fortuner-for-sale-in-zambia', ...Array.from({ length: 100 }, (_, i) => `https://zamarket.shop/s/p${i}`)]
  const a = todaysUrls(all, 25, 1); const b = todaysUrls(all, 25, 2)
  assert.equal(a.length, 25)
  assert.ok(a.includes('https://zamarket.shop/motors') && b.includes('https://zamarket.shop/motors'))
  assert.notDeepEqual(a.slice(5), b.slice(5))
})

test('a backlink counts only if our link is really on the page', () => {
  assert.deepEqual(linkOnPage('<p>See <a href="https://zamarket.shop/find/car" rel="nofollow">Find my car</a></p>'), { found: true, target: 'https://zamarket.shop/find/car', anchor: 'Find my car', rel: 'nofollow' })
  assert.equal(linkOnPage('<p>zamarket.shop is mentioned but not linked</p>').found, false)
})

test('Search Console sign-in uses a signed service-account token', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token')
    const jwt = decodeURIComponent(String(init.body).split('assertion=')[1])
    const [h, p, sig] = jwt.split('.')
    assert.ok(crypto.createVerify('RSA-SHA256').update(`${h}.${p}`).verify(publicKey, Buffer.from(sig.replace(/-/g, '+').replace(/_/g, '/'), 'base64')))
    assert.match(Buffer.from(p, 'base64').toString(), /webmasters/)
    return new Response(JSON.stringify({ access_token: 'tok' }), { status: 200 })
  }
  assert.equal(await gscToken({ client_email: 'x@y.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }), 'tok')
})

test('backlink prospects: the site must exist; made-up sites are dropped', async () => {
  globalThis.fetch = async (url) => {
    if (String(url).startsWith('https://api.openai.com')) return new Response(JSON.stringify({ output: [{ type: 'web_search_call', action: { sources: [{ url: 'https://dir.example.zm/add' }] } }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ sites: [
      { url: 'https://dir.example.zm/add', site_name: 'Zed Directory', category: 'directory', why: 'Lists Lusaka businesses', quote: 'Add your business for free', contact: null },
      { url: 'https://invented.example/', site_name: 'Invented', category: 'blog', why: 'x', quote: 'y', contact: null },
    ] }) }] }], usage: { input_tokens: 1000, output_tokens: 100 } }), { status: 200 })
    if (String(url) === 'https://dir.example.zm/add') return new Response('<h1>Zed Directory</h1><p>Add your business for free. Lusaka, Zambia.</p>', { status: 200 })
    return new Response('nope', { status: 404 })
  }
  const r = await findProspects('k', 'Zambia business directory')
  assert.equal(r.sites.length, 1)
  assert.equal(r.sites[0].site_name, 'Zed Directory')
  assert.ok(r.sites[0].score >= 70)
  assert.equal(r.sites[0].verification, 'verified')
})

test('SEO engine: reviewed pages only, never thin, never claims volumes, scheduled jobs', () => {
  const sql = read('supabase/migrations/20261201f_seo_engine_REVIEW.sql')
  assert.match(sql, /A page with too little on it would hurt, not help/)
  assert.match(sql, /Write \(or check\) an introduction/)
  assert.match(sql, /jsonb_array_length\(seo_items\(l\.filter, l\.kind, l\.min_items\)\) >= l\.min_items/)
  assert.match(sql, /source text not null check \(source in \('search_console', 'stock', 'demand'\)\)/)
  assert.match(sql, /channel = 'search'/)
  assert.match(read('netlify/functions/seo-tick.js'), /schedule: '7 \* \* \* \*'/)
  assert.match(read('netlify/functions/sitemap.js'), /rpc\/landing_pages_live/)
  assert.match(read('netlify/edge-functions/seo.js'), /'@type': 'BreadcrumbList'/)
  assert.match(read('src/App.jsx'), /path="\/cars\/:slug"/)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 49 of 54 — 20261201f_seo_engine_REVIEW\.sql/)
})
