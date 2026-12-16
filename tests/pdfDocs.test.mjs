import test from 'node:test'
import assert from 'node:assert/strict'
import { receiptPdf, agreementPdf, statementPdf, docFilename, kwacha } from '../src/lib/pdfDocs.js'
import { buildAttachments } from '../netlify/functions/alert-tick.js'
import { agreementPreview } from '../src/lib/agreements.js'

const isPdf = (b) => Buffer.from(b.slice(0, 5)).toString() === '%PDF-'
const receipt = { number: 'R-1', order_number: 1, issued_at: '2026-12-15T09:00:00Z', method: 'airtel_money', reference: 'X', verify_code: 'AB',
  buyer: { name: 'Mary “Mutale” Banda', phone: '0977', email: 'm@x.co' }, items: [{ name: 'Hoodie — grey ✓', seller: 'Shop', qty: 1, price: 450, amount: 450, note: 'Order ahead' }],
  subtotal: 450, discount: 0, delivery_fee: 0, total: 450 }

test('receipt, agreement and statement are real PDFs, even with curly quotes and ticks in names', async () => {
  assert.ok(isPdf(await receiptPdf(receipt)))
  assert.ok(isPdf(await agreementPdf({ ref: 'AG1', kind: 'wakala', order_number: 1, price: 600, item_cost: 500, service_fee: 100, quantity: 1, item_name: 'Phone', terms: Array(12).fill('A long term that wraps across more than one line of the page so that the agreement runs over onto a second page.') })))
  assert.ok(isPdf(await statementPdf({ number: 'PS-1', payee_type: 'reseller', payee_name: 'A', total: 25, method: 'Cash', lines: [{ label: 'Bonus', sale: null, amount: 25 }] })))
})

test('file names carry the document number', () => {
  assert.equal(docFilename('receipt', { number: 'R-9' }), 'ZaMarket receipt R-9.pdf')
  assert.equal(docFilename('agreement', { ref: 'AG2' }), 'ZaMarket agreement AG2.pdf')
  assert.equal(kwacha(1410), 'K1,410.00')
})

test('an email never goes out without the PDF it promises', async () => {
  const att = await buildAttachments([{ type: 'receipt', id: 'r' }], async () => receipt)
  assert.equal(att[0].filename, 'ZaMarket receipt R-1.pdf')
  assert.ok(att[0].content.length > 1000)
  await assert.rejects(buildAttachments([{ type: 'receipt', id: 'r' }], async () => null), /not found/)
  assert.deepEqual(await buildAttachments(null, async () => null), [])
})

test('checkout agreement: ZaMarket delivers, keeps its share, and guarantees the refund for free', () => {
  const salam = agreementPreview({ fulfilment: 'salam', name: 'Hoodie', qty: 1, price: 450, salam_days: 14, salam_spec: 'Grey, L', vendor_name: 'Lusaka Threads' }).join(' ')
  assert.match(salam, /ZaMarket delivers the item/)
  assert.match(salam, /keeps its agreed share/)
  assert.match(salam, /free of charge/)
  assert.doesNotMatch(salam, /in trust/)
  const wakala = agreementPreview({ fulfilment: 'wakala', name: 'Phone', qty: 1, price: 600, wakala_fee: 100, vendor_name: 'Shop' }).join(' ')
  assert.match(wakala, /ZaMarket collects the item/)
  assert.doesNotMatch(wakala, /in trust/)
})

test('order-ahead and we-buy-it videos: price first, then one quick in-writing, money-back scene', async () => {
  const { aheadVideo } = await import('../src/lib/madeToOrder.js')
  for (const p of [{ fulfilment: 'salam', salam_days: 14, price: 450, name: 'Hoodie', vendor_name: 'Shop' }, { fulfilment: 'wakala', price: 600, wakala_fee: 100, wakala_cost: 500, name: 'Phone' }]) {
    const v = aheadVideo(p)
    // One quick scene over the product photo, not two full-screen cards.
    assert.deepEqual(v.scenes.map((s) => s.type), ['trust'])
    assert.match(v.scenes[0].say, /in writing: a signed agreement, emailed to you/)
    assert.match(v.scenes[0].say, /all your money back, guaranteed by ZaMarket/)
    assert.equal(v.scenes[0].ticks.length, 3)
    for (const t of v.scenes[0].ticks) assert.ok(t.length <= 36, t)
    assert.ok(v.sub.length <= 36, v.sub)
    assert.ok(v.caption.some((c) => /Written agreement/.test(c)))
  }
})
