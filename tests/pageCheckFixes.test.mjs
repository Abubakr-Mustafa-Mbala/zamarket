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
