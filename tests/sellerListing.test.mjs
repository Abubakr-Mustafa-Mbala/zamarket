import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { blankListing, missing, firstMissing, toRow, stockCall, fromProduct, isEasy } from '../src/lib/sellerListing.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const full = () => ({ ...blankListing(), images: ['a.jpg'], name: 'Black handbag', category: 'Fashion', condition: 'New', about: 'Leather, two pockets.', take: '250', count: '3', sizes: 'S, M, M', colours: 'Black' })

test('each step says in plain words what is missing, and a full one can be sent', () => {
  const f = blankListing()
  assert.match(missing(0, f), /photo/)
  assert.match(missing(1, f), /what the item is/)
  assert.match(missing(2, { ...f, take: '0' }), /want to receive/)
  assert.match(missing(3, { ...f, count: '0' }), /how many/i)
  assert.equal(firstMissing(f), 0)
  assert.equal(firstMissing(full()), -1)
})

test('the saved row holds only what the seller was asked, and never the shop price or commission', () => {
  const r = toRow(full())
  assert.equal(r.vendor_price, 250)
  assert.equal(r.description, 'Condition: New.\nLeather, two pockets.')
  assert.deepEqual(r.options, [{ name: 'Size', choices: ['S', 'M'] }, { name: 'Colour', choices: ['Black'] }])
  for (const k of ['price', 'commission_type', 'cost_override', 'stock_available', 'status']) assert.ok(!(k in r), k)
  assert.deepEqual(stockCall(full()), { p_count: 3, p_track: true })
  assert.equal(stockCall({ ...full(), have: 'order' }), null)
  assert.equal(toRow({ ...full(), have: 'order', days: '4' }).lead_time_days, 4)
  assert.equal(toRow({ ...full(), category: 'Food & cakes' }).description, 'Leather, two pockets.', 'food is never called new or used')
})

test('opening a saved product and saving it again changes nothing', () => {
  const f = full()
  const p = { id: 'x', status: 'draft', tracks_stock: true, stock_available: 3, ...toRow({ ...f, otherOptions: [{ name: 'Strap', choices: ['Long', 'Short'] }] }) }
  assert.deepEqual(toRow(fromProduct(p)), toRow({ ...f, otherOptions: [{ name: 'Strap', choices: ['Long', 'Short'] }] }))
  const copy = fromProduct(p, { copy: true })
  assert.equal(copy.id, null)
  assert.deepEqual(copy.images, [])
})

test('cars and order ahead keep the full form', () => {
  assert.equal(isEasy({ offering_type: 'vehicle' }), false)
  assert.equal(isEasy({ fulfilment: 'salam' }), false)
  assert.equal(isEasy({ fulfilment: 'in_stock' }), true)
})

test('a dropped line never makes the same product twice', () => {
  const src = read('src/pages/vendor/AddProduct.jsx')
  assert.match(src, /idRef\.current = data\.id/)
  assert.match(src, /if \(idRef\.current\)/)
})

test("the manager's data shows only while it is due, and the seller buttons pass the guard", () => {
  const pay = read('src/pages/admin/ManagerPay.jsx')
  assert.match(pay, /\{part && \(\s*<div className="mp-box">\s*<small>Data allowance/)
  assert.doesNotMatch(pay, /Weeks left/)
  assert.match(read('src/components/PeopleToPay.jsx'), /for \(const y of d\?\.due \|\| \[\]\)/)
  const sql = read('supabase/migrations/20261226b_sellers_and_weekly_data_REVIEW.sql')
  assert.equal(sql.match(/set_config\('app\.seller_action', '', true\)/g).length, 3)
  assert.match(sql, /::product_status/)
  assert.match(sql, /if not is_founder\(\) then raise exception 'Only Abubakr can see this'/)
})
