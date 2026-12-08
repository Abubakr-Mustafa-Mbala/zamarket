import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync('src/lib/photos.js', 'utf8')
const { borderBox } = await import('../src/lib/borderBox.js')

function canvas(w, h, inner) {
  const d = new Uint8ClampedArray(w * h * 4).fill(255)
  for (let y = inner.y; y < inner.y + inner.h; y++) for (let x = inner.x; x < inner.x + inner.w; x++) { const i = (y * w + x) * 4; d[i] = 90; d[i + 1] = 100; d[i + 2] = 110 }
  return d
}

test('white bands round a photo are found and cut to the photo itself', () => {
  const box = borderBox(canvas(200, 200, { x: 40, y: 8, w: 120, h: 184 }), 200, 200)
  assert.deepEqual(box, { x: 40, y: 8, w: 120, h: 184 })
})
test('a photo without bands is left alone', () => {
  assert.equal(borderBox(canvas(100, 100, { x: 0, y: 0, w: 100, h: 100 }), 100, 100), null)
})
test('new uploads keep their own shape (no square canvas)', () => {
  assert.doesNotMatch(src.slice(src.indexOf('export async function tidyPhoto'), src.indexOf('export async function trimPhotoUrl')), /fillRect/)
})

test('shoppers never see the white strips: photos are cleaned as they appear', () => {
  assert.match(readFileSync('src/main.jsx', 'utf8'), /startTrimOnShow\(\)/)
  assert.match(readFileSync('src/lib/trimOnShow.js', 'utf8'), /borderBox\(/)
})

test('a page opened before an update reloads onto the new version instead of failing', async () => {
  const { isStale } = await import('../src/lib/staleReload.js')
  assert.ok(isStale(new Error('Failed to fetch dynamically imported module: https://zamarket.shop/assets/videoRender-N7VK6tED.js')))
  assert.ok(!isStale(new Error('Network down')))
  assert.match(readFileSync('src/lib/videoJobs.js', 'utf8'), /if \(isStale\(e\)\) \{ job\.status = 'waiting'/)
  assert.match(readFileSync('src/main.jsx', 'utf8'), /watchForUpdates\(\)/)
})

test('adverts ask to order once, and say free delivery only when Settings include it', async () => {
  const lv = readFileSync('src/lib/listingVideo.js', 'utf8')
  assert.match(lv, /export function closingLine\(kind, slides = \[\], \{ freeDelivery = false \} = \{\}\)/)
  assert.match(lv, /freeDelivery \? 'with free delivery in Lusaka' : 'delivered in Lusaka'/)
  assert.doesNotMatch(lv, /'Order it on ZaMarket today\.'/)
  assert.doesNotMatch(lv, /say: 'Order on zamarket dot shop, delivered in Lusaka\.'/)
  assert.match(readFileSync('src/pages/admin/VideoMaker.jsx', 'utf8'), /closingLine\(kind, cut, \{ freeDelivery: settings\?\.delivery_included/)
})
