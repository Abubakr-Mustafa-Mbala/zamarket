import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { blobs, groundLine, isRoom, letterRow, roomCut, roomFacts, roomScenes } from '../src/lib/showroom.js'

let n = 0; const id = () => `s${n += 1}`
const v = { seats: '7 seats', drive: '4x4', transmission: 'Automatic', engine: '2.0L Petrol', fuel: 'Petrol', mileage_km: '109800', papers: 'Zambian registered', location: 'Lusaka' }
const kinds = ['exterior_front', 'exterior_side', 'exterior_rear', 'dashboard', 'interior_front', 'interior_rear']
const match = { cover: 0, photos: kinds.map((kind, index) => ({ index, kind })), features: [{ feature: 'Navigation', photo: 3, sure: 'yes' }, { feature: 'Leather seats', photo: 4, sure: 'maybe' }] }
const images = kinds.map((k) => `https://x/${k}.jpg`)

test('the walk goes front, side, inside, back, with only what the listing says', () => {
  const s = roomScenes({ v, title: '2017 Land Rover', price: 'K550,000', images, match, id })
  assert.deepEqual(s.map((x) => x.shot), ['dark', 'front', 'side', 'inside', 'inside', 'inside', 'rear'])
  assert.equal(s[0].line, 'What does\nK550,000 get you?'); assert.equal(s[2].line, 'Seven seats.\n4x4. Automatic.')
  assert.equal(s[3].line, 'Navigation.'); assert.ok(!s.some((x) => /leather/i.test(x.line)), 'a feature the check was not sure of is not claimed')
  assert.match(s[0].note, /^Virtual showroom\. The car is in Lusaka\.$/); assert.ok(isRoom(s))
})
test('nothing is made up when the listing is silent', () => {
  assert.deepEqual(roomFacts({}), { side: [], rear: [], papers: '' })
  const s = roomScenes({ v: {}, title: 'A car', price: '', images, match, id }); assert.ok(!s.some((x) => /K0|undefined|null|NaN/.test(x.line + x.say))); assert.equal(s[0].note, 'Virtual showroom.')
})
test('without a side or back photo those scenes are left out', () => {
  const m = { cover: 0, photos: [{ index: 0, kind: 'exterior_front' }, { index: 1, kind: 'dashboard' }], features: [] }
  assert.deepEqual(roomScenes({ v, title: 'x', price: 'K1', images: images.slice(0, 2), match: m, id }).map((x) => x.shot), ['dark', 'front', 'inside'])
})
test('the short cut drops stops inside, never the walk round', () => {
  const s = roomScenes({ v, title: 'x', price: 'K1', images, match, id }); assert.deepEqual(roomCut(s, 5).map((x) => x.shot), ['dark', 'front', 'side', 'inside', 'rear'])
})
test('the floor line runs from tyre to tyre, under the body', () => {
  const b = Array.from({ length: 200 }, (_, x) => (x > 20 && x < 50) || (x > 150 && x < 180) ? 100 : 70); const g = groundLine(b)
  assert.ok(Math.abs(g[100] - 100) < 1); assert.ok(g[0] < 90)
})
test('a phone number on the glass is found; a few stickers are not', () => {
  const w = 200; const h = 100; const on = new Uint8Array(w * h); const box = (x, y) => { for (let j = 0; j < 8; j += 1) for (let i = 0; i < 4; i += 1) on[(y + j) * w + x + i] = 1 }
  for (let k = 0; k < 9; k += 1) box(20 + k * 8, 20); assert.equal(letterRow(blobs(on, w, h, 5), h).length, 9)
  const few = new Uint8Array(w * h); for (let j = 0; j < 8; j += 1) for (let i = 0; i < 4; i += 1) few[(20 + j) * w + 20 + i] = 1; assert.equal(letterRow(blobs(few, w, h, 5), h).length, 0)
})
test('an affiliate’s copy keeps the showroom ending and its note', async () => {
  const kit = await readFile(new URL('../src/lib/shareKit.js', import.meta.url), 'utf8'); const page = await readFile(new URL('../src/pages/admin/VideoMaker.jsx', import.meta.url), 'utf8')
  assert.match(kit, /room \? \{ room \}/); assert.match(page, /room: true, foot: cut\.find/)
})
