import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { aheadText, aheadShort, isAhead, itemCost, deliverByDate } from '../src/lib/madeToOrder.js'

test('order ahead (salam) asks for the full price, an exact description and a fixed date', () => {
  const p = { fulfilment: 'salam', salam_days: 14, price: 300 }
  assert.match(aheadText(p), /full price/)
  assert.match(aheadText(p), /No deposit/)
  assert.match(aheadText(p), /delivered by \w+day \d+ \w+/)
  assert.equal(deliverByDate(p, new Date(2026, 11, 14)), new Date(2026, 11, 28).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }))
  assert.match(aheadShort(p), /within 2 weeks of payment/)
})

test('we buy it for you (wakala) shows the item money held in trust and the fee apart', () => {
  const p = { fulfilment: 'wakala', price: 580, wakala_fee: 80 }
  assert.equal(itemCost(p), 500)
  assert.match(aheadText(p), /K500/)
  assert.match(aheadText(p), /service fee is K80/)
  assert.match(aheadText(p), /difference back/)
})

test('on request takes no money, and the deposit pre-order is gone everywhere', () => {
  assert.match(aheadText({ fulfilment: 'request' }), /pay nothing/)
  assert.ok(isAhead({ fulfilment: 'request' }))
  assert.ok(!isAhead({ fulfilment: 'pre_order' }))
  for (const f of ['src/pages/admin/Products.jsx', 'src/pages/public/Checkout.jsx', 'src/pages/public/Marketplace.jsx', 'src/components/OfferingCard.jsx']) {
    assert.doesNotMatch(readFileSync(f, 'utf8'), /'pre_order'|deposit to place the order/i, f)
  }
})

test('the database refuses an order for an item that is only on request', () => {
  const sql = readFileSync('supabase/migrations/20261214b_halal_ahead_REVIEW.sql', 'utf8')
  assert.match(sql, /if p\.fulfilment = 'request' then\s+raise exception/)
  assert.match(sql, /coalesce\(salam_days, 0\) between 1 and 365 and length\(coalesce\(salam_spec, ''\)\) >= 20 and salam_commit/)
  assert.match(sql, /update public\.products set fulfilment = 'request' where fulfilment = 'pre_order'/)
})
