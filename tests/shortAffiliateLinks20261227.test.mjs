import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { affiliateHome, productShareUrl } from '../src/lib/affiliateLinks.js'
import { PAGE_NAMES, shopOrAffiliateName } from '../src/lib/pageNames.js'
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const sql = read('supabase/migrations/20261227_short_affiliate_links_REVIEW.sql')

test("an affiliate's own link is only their name; a product keeps the longer form", () => {
  assert.equal(affiliateHome('https://zamarket.shop/', 'Zoe'), 'https://zamarket.shop/zoe')
  assert.equal(affiliateHome('https://zamarket.shop', ''), '')
  assert.equal(productShareUrl('https://zamarket.shop', { slug: 'kettle' }, 'reseller', 'Zoe'), 'https://zamarket.shop/r/zoe/kettle')
})
test('every page of the site is known, and its name can never be an affiliate or a shop', () => {
  const routes = new Set([...read('src/App.jsx').matchAll(/path="\/([a-z][a-z-]*)/g)].map((m) => m[1]))
  assert.ok(routes.size > 25)
  const kept = sql.slice(0, sql.indexOf('$$;'))
  for (const r of routes) { assert.ok(PAGE_NAMES.has(r), `pageNames.js: ${r}`); assert.ok(kept.includes(`'${r}'`), `reserved_slug: ${r}`) }
  assert.equal(shopOrAffiliateName('/zoe'), 'zoe')
  assert.equal(shopOrAffiliateName('/about'), '')
  assert.equal(shopOrAffiliateName('/'), '')
  assert.equal(shopOrAffiliateName('/rasma/cake'), '')
})
test('a name that is not a shop is checked as an affiliate, keeping its tag, and is counted once', () => {
  const m = read('src/pages/public/Marketplace.jsx')
  assert.match(m, /rpc\('affiliate_link_ok', \{ p_code: slug \}\)/)
  assert.match(m, /nav\(`\/r\/\$\{encodeURIComponent\(slug\.toLowerCase\(\)\)\}\$\{window\.location\.search\}`, \{ replace: true \}\)/)
  assert.match(read('src/lib/traffic.js'), /if \(!sure && shopOrAffiliateName\(path\)\) return/)
})
test('the database keeps shops and affiliates apart and says only yes or no', () => {
  assert.match(sql, /before insert or update of code on public\.resellers/)
  assert.match(sql, /returns boolean\s+language sql stable security definer/)
  assert.match(sql, /status = 'approved'/)
})
