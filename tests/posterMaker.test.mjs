import test from 'node:test'
import assert from 'node:assert/strict'
import { boxOf, grow, isOnWhite, mainPieces } from '../src/lib/cutOut.js'
import { headIdeas, priceWords, twoLines, wrapWords } from '../src/lib/brandPoster.js'

test('a saving is only shown when the listing has a real higher price', () => {
  const m = (n) => `K${n}`
  assert.deepEqual(priceWords({ price: 2070, normal_price: 2500 }, m), { price: 'K2070', was: 'K2500', save: 'Save K430' })
  assert.deepEqual(priceWords({ price: 255, normal_price: null }, m), { price: 'K255', was: '', save: '' })
  assert.deepEqual(priceWords({ price: 300, normal_price: 250 }, m), { price: 'K300', was: '', save: '' })
})
test('seats are only promised when the listing says so', () => {
  assert.equal(headIdeas('Car', { seats: '7 seats', make: 'Land Rover', model: 'Discovery' })[0], 'Seven seats. Room for all.')
  assert.ok(!headIdeas('Car', { seats: '5', make: 'Toyota', model: 'Vitz' }).some((x) => /seven/i.test(x)))
  assert.deepEqual(headIdeas('Something nobody has written for', null), [])
})
test('two sentences take two lines, and words wrap to the width', () => {
  assert.equal(twoLines('Potato in. Chips out.'), 'Potato in.\nChips out.')
  assert.equal(twoLines('One\nTwo. Three.'), 'One\nTwo. Three.')
  assert.deepEqual(wrapWords((t) => t.length, 'Big motor.\nHome', 5), ['Big', 'motor.', 'Home'])
})
test('small bits beside the product are dropped, the product is kept', () => {
  const w = 10; const on = new Uint8Array(100); for (let y = 2; y < 8; y += 1) for (let x = 1; x < 6; x += 1) on[y * w + x] = 1; on[9] = 1
  const k = mainPieces(on, w, 10); assert.equal(k[9], 0); assert.equal(k[3 * w + 3], 1)
  assert.deepEqual(boxOf(k, w, 10), { x: 0.1, y: 0.2, w: 0.5, h: 0.6 })
  assert.equal(grow(k, w, 10, 1)[1 * w + 3], 1)
})
test('a photo on white is recognised', () => {
  const px = (v) => { const d = new Uint8ClampedArray(20 * 20 * 4); for (let i = 0; i < d.length; i += 1) d[i] = i % 4 === 3 ? 255 : v; return d }
  assert.equal(isOnWhite(px(255), 20, 20), true); assert.equal(isOnWhite(px(120), 20, 20), false)
})
test('the black background reaches the drawing, the cut-out and the academy', async () => {
  const { readFile } = await import('node:fs/promises')
  const page = await readFile(new URL('../src/pages/admin/PosterMaker.jsx', import.meta.url), 'utf8')
  const kit = await readFile(new URL('../src/lib/shareKit.js', import.meta.url), 'utf8')
  assert.match(page, /dark: onBlack/); assert.match(page, /light: lightStrip, night \}\)/); assert.match(kit, /night: !!night/)
})
