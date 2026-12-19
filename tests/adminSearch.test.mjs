import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { searchPages, RECORD_KINDS } from '../src/lib/adminSearch.js'
import { ALL_TOOLS } from '../src/lib/marketingTools.js'

const staffNav = [{ to: '/admin', label: 'Today' }, { to: '/admin/finance', label: 'Payouts and finance' }, { to: '/admin/products', label: 'Products' }]
const mkNav = [{ to: '/admin', label: 'Today' }, { to: '/admin/marketing/day', label: 'My day' }]

test('pages: menu items, marketing sections and every marketing tool are searchable, without duplicates', () => {
  assert.equal(searchPages('payouts', staffNav, ALL_TOOLS)[0].to, '/admin/finance')
  assert.ok(searchPages('my day', mkNav, ALL_TOOLS).some((x) => x.to === '/admin/marketing/day'))
  assert.ok(searchPages('calls', mkNav, ALL_TOOLS).some((x) => x.to === '/admin/marketing/calls'))
  const day = searchPages('day', mkNav, ALL_TOOLS, 50).filter((x) => x.to === '/admin/marketing/day')
  assert.equal(day.length, 1)
})

test('money tools are hidden from someone without money pages', () => {
  assert.equal(searchPages('coupon', mkNav, ALL_TOOLS).length, 0)
  assert.ok(searchPages('coupon', staffNav, ALL_TOOLS).length > 0)
})

test('the box searches records too, through admin_search, with Call and WhatsApp for people', () => {
  const box = fs.readFileSync('src/components/AdminSearch.jsx', 'utf8')
  assert.match(box, /supabase\.rpc\('admin_search', \{ p_q: t \}\)/)
  assert.match(box, /Search everything/)
  assert.match(box, /tel:/); assert.match(box, /wa\.me/)
  assert.deepEqual(Object.keys(RECORD_KINDS), ['product', 'car', 'order', 'customer', 'affiliate', 'seller', 'lead', 'business', 'request'])
  const sql = fs.readFileSync('supabase/migrations/20261219c_admin_search_REVIEW.sql', 'utf8')
  assert.match(sql, /if not \(staff or mk\) then raise exception/)
  assert.match(sql, /where staff and \(o\.order_number/)
  assert.match(sql, /where staff and \(lower\(coalesce\(c\.full_name/)
  assert.match(sql, /from public, anon/)
})

test('customers and leads open filtered from a search result', () => {
  for (const f of ['src/pages/admin/Customers.jsx', 'src/pages/marketing/Leads.jsx']) assert.match(fs.readFileSync(f, 'utf8'), /get\('q'\)/)
})
