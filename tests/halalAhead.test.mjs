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
  assert.match(aheadShort(p), /pay in full after our call, delivered within 2 weeks of paying/)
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

test('videos say each way of selling clearly, with real amounts and no dates', async () => {
  const { aheadVideo } = await import('../src/lib/madeToOrder.js')
  const s = aheadVideo({ fulfilment: 'salam', salam_days: 14, price: 600 })
  assert.match(s.line, /Pay K600 now\. Delivered in 2 weeks/)
  assert.match(s.say, /Pay K600 now/)
  assert.match(s.scenes[0].say, /all your money back/)
  const w = aheadVideo({ fulfilment: 'wakala', price: 600, wakala_cost: 500, wakala_fee: 100 })
  assert.match(w.line, /Item K500 \+ service fee K100/)
  assert.ok(w.scenes[0].ticks.some((t) => /get the difference/.test(t)))
  assert.ok(w.caption.some((t) => /difference back/.test(t)))
  const r = aheadVideo({ fulfilment: 'request', price: 300 })
  assert.match(r.say, /pay nothing now/)
  assert.equal(r.cta, 'Request it free on ZaMarket')
  assert.equal(aheadVideo({ fulfilment: 'in_stock' }), null)
  for (const v of [s, w, r]) assert.doesNotMatch(v.say + v.line + v.sub, /\b(Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day\b/)
})

test('a request video never tells people to order, and wakala earns from the fee only', async () => {
  const fs = await import('node:fs')
  const { closingLine } = await import('../src/lib/listingVideo.js').catch(() => ({}))
  if (closingLine) assert.match(closingLine('product', [{ say: 'Request it for free and pay nothing now.' }]), /^Request it free/)
  const sql = fs.readFileSync(new URL('../supabase/migrations/20261214c_wakala_economics_REVIEW.sql', import.meta.url), 'utf8')
  assert.match(sql, /wakala_share_pct/)
  assert.match(sql, /wakala_min_fee/)
  assert.match(sql, /coalesce\(p_product\.wakala_fee, 0\) else p_unit_price/)
  assert.match(sql, /trg_shelf_price before insert or update of vendor_price, vendor_id, owner_type, fulfilment, wakala_cost, wakala_fee/)
})

test('the written agreements carry the salam conditions and need the buyer to agree', async () => {
  const fs = await import('node:fs')
  const { agreementPreview } = await import('../src/lib/agreements.js')
  const salam = agreementPreview({ fulfilment: 'salam', name: 'Tecno Spark 20', qty: 1, price: 600, salam_days: 14, salam_spec: 'Tecno Spark 20, 128 GB, black, sealed', vendor_name: 'Test Shop' }).join(' ')
  for (const must of [/matching exactly this description/, /not one particular unit/, /paid in full/, /within 2 weeks/, /even if their supplier fails/, /to wait, or to cancel/, /no penalty, interest or extra charge/, /may not resell/, /2:282/]) assert.match(salam, must)
  const wakala = agreementPreview({ fulfilment: 'wakala', name: 'Phone', qty: 1, price: 600, wakala_fee: 100, wakala_cost: 500 }).join(' ')
  for (const must of [/agent/, /K500/, /K100/, /receipt/, /asks you first/]) assert.match(wakala, must)
  const sql = fs.readFileSync(new URL('../supabase/migrations/20261215d_sale_agreements_REVIEW.sql', import.meta.url), 'utf8')
  assert.match(sql, /Please read and tick the agreement/)
  assert.match(sql, /queue_email\(a\.buyer_email/)
  const co = fs.readFileSync(new URL('../src/pages/public/Checkout.jsx', import.meta.url), 'utf8')
  assert.match(co, /I have read and agree to the Order ahead agreement/)
  assert.match(co, /terms_agreed/)
})
