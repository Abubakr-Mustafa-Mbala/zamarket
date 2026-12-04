import test from 'node:test'
import assert from 'node:assert/strict'
import handler from '../netlify/edge-functions/seo.js'
import { auditHtml } from '../netlify/seo-core.js'

// The 11 problems the live page check reported on 4 Dec 2026, run through the same check.
const shell = '<html><head><title>ZA Market</title></head><body><div id="root"></div></body></html>'
const context = { next: async () => new Response(shell, { headers: { 'content-type': 'text/html' } }) }
const data = (u) => {
  if (u.includes('/meal_deals')) return [{ title: 'Home Lunch at Work', slug: 'home-lunch-at-work-2n8a', tagline: 'Homemade by Rasma cakery and pastry' }]
  if (u.includes('/public_vendors?select=business_name,slug,category,town')) return [{ business_name: 'Musa', slug: 'musa', category: 'Electronics', town: 'Lusaka' }, { business_name: 'Rasma cakery and pastry', slug: 'rasma', category: 'Food', town: 'Lusaka' }]
  if (u.includes('/public_vendors?slug=eq.musa')) return [{ business_name: 'Musa', description: 'Phones.', category: 'Electronics', town: 'Lusaka', slug: 'musa' }]
  if (u.includes('/public_products?vendor_slug=eq.musa')) return [{ name: 'Samsung Galaxy A15', slug: 'samsung-a15', price: 2899 }, { name: 'Tecno Spark 20', slug: 'tecno-spark-20', price: 2100 }]
  return []
}

for (const path of ['/lunch', '/musa', '/sellers', '/about', '/grow', '/how-it-works', '/protection', '/giveaways']) {
  test(`page check passes on ${path}`, async () => {
    const D = globalThis.Deno; const F = globalThis.fetch
    globalThis.Deno = { env: { get: (k) => ({ VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon' })[k] } }
    globalThis.fetch = async (u) => new Response(JSON.stringify(data(String(u))), { status: 200, headers: { 'content-type': 'application/json' } })
    try {
      const html = await (await handler(new Request(`https://zamarket.shop${path}`), context)).text()
      const r = auditHtml(`https://zamarket.shop${path}`, 200, html)
      assert.deepEqual(r.issues.map((i) => `${i.kind}: ${i.detail}`), [])
    } finally { globalThis.Deno = D; globalThis.fetch = F }
  })
}

test('car titles fit what Google shows; shares keep the full title with the price', async () => {
  const { vehicleSeo, fitTitle } = await import('../netlify/edge-functions/seo.js')
  const cars = [
    { name: '2016 Land Rover Range Rover Evoque 2.0L Turbo Petrol', price: 385000, page: { vehicle: { year: 2016, make: 'Land Rover', model: 'Range Rover Evoque', location: 'Lusaka' } } },
    { name: '2017 Jaguar XE 2.0D R-Sport', price: 299000, page: { vehicle: { year: 2017, make: 'Jaguar', model: 'XE', location: 'Lusaka' } } },
    { name: '2021 Land Rover Discovery Sport 2.0L Turbo Diesel 4WD', price: 650000, page: { vehicle: { year: 2021, make: 'Land Rover', model: 'Discovery Sport', location: 'Lusaka' } } },
  ]
  for (const c of cars) {
    const r = vehicleSeo(c, 'https://zamarket.shop/p/x')
    assert.ok(r.searchTitle.length <= 60, `${r.searchTitle} (${r.searchTitle.length})`)
    assert.match(r.searchTitle, /\| ZaMarket$/)
    assert.match(r.title, /K\d/)
  }
  assert.equal(fitTitle(['a'.repeat(70), 'Short title | ZaMarket']), 'Short title | ZaMarket')
})
