import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { ICONS, iconFor } from '../src/lib/carIcons.js'
import { blobs, groundLine, isRoom, letterRow, plateSized, platesIn, roomCut, roomFacts, roomScenes, wantsRing, belongs, lookFit } from '../src/lib/showroom.js'

let n = 0; const id = () => `s${n += 1}`
const v = { seats: '7 seats', drive: '4x4', transmission: 'Automatic', engine: '2.0L Petrol', fuel: 'Petrol', mileage_km: '109800', papers: 'Zambian registered', location: 'Lusaka' }
const kinds = ['exterior_front', 'exterior_side', 'exterior_rear', 'dashboard', 'interior_front', 'interior_rear']
const match = { cover: 0, photos: kinds.map((kind, index) => ({ index, kind })), features: [{ feature: 'Navigation', photo: 3, sure: 'yes' }, { feature: 'Leather seats', photo: 4, sure: 'maybe' }] }
const images = kinds.map((k) => `https://x/${k}.jpg`)

test('the walk goes front, side, inside, back, with only what the listing says', () => {
  const s = roomScenes({ v, title: '2017 Land Rover', price: 'K550,000', images, match, id })
  assert.deepEqual(s.map((x) => x.shot), ['dark', 'front', 'side', 'inside', 'inside', 'inside', 'rear'])
  assert.equal(s[0].line, '2017 Land Rover.\n109,800 km.'); assert.equal(s[0].say, 'This is the 2017 Land Rover, with 109,800 kilometres on the clock.')
  assert.deepEqual(s[1].rows, [['Mileage', '109,800 km'], ['Gearbox', 'Automatic'], ['Engine', '2.0L petrol'], ['Drive', '4x4']]); assert.equal(s[1].say, 'Automatic, four by four, with a 2.0 litre petrol engine, and seven seats.')
  assert.equal(s.at(-1).line, 'Zambian registered.\nK550,000.'); assert.equal(s.at(-1).say, 'Zambian registered. 550,000 kwacha.')
  assert.equal(s[3].line, 'The dashboard.', 'navigation cannot be seen in a photo, so it is not named over one'); assert.ok(!s.some((x) => /leather/i.test(x.line)), 'a feature the check was not sure of is not claimed')
  assert.ok(s.every((x) => x.shot !== 'side' || !x.ticks), 'no feature is named over a photo that does not show it')
  assert.match(s[0].note, /^Virtual showroom\. The car is in Lusaka\.$/); assert.ok(isRoom(s))
})
test('nothing is made up when the listing is silent', () => {
  assert.deepEqual(roomFacts({}), { km: '', rows: [], say: '', papers: '' })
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
test('a phone number on the glass is found; a badge and a few stickers are not', () => {
  const w = 200; const h = 100; const on = new Uint8Array(w * h); const box = (x, y) => { for (let j = 0; j < 8; j += 1) for (let i = 0; i < 4; i += 1) on[(y + j) * w + x + i] = 1 }
  for (let k = 0; k < 9; k += 1) box(20 + k * 6, 20); assert.equal(letterRow(blobs(on, w, h, 5)).length, 9)
  on.fill(0); for (let k = 0; k < 9; k += 1) box(20 + k * 12, 20); assert.equal(letterRow(blobs(on, w, h, 5)).length, 0, 'a badge with spread letters stays')
  const few = new Uint8Array(w * h); for (let j = 0; j < 8; j += 1) for (let i = 0; i < 4; i += 1) few[(20 + j) * w + 20 + i] = 1; assert.equal(letterRow(blobs(few, w, h, 5)).length, 0)
})
test('an affiliate’s copy keeps the showroom ending and its note', async () => {
  const kit = await readFile(new URL('../src/lib/shareKit.js', import.meta.url), 'utf8'); const page = await readFile(new URL('../src/pages/admin/VideoMaker.jsx', import.meta.url), 'utf8')
  assert.match(kit, /room \? \{ room \}/); assert.match(page, /room: true, foot: cut\.find/)
})

test('a yellow plate with writing is found; plain yellow tape and a lamp in red are not', () => {
  const w = 400; const h = 300; const make = (writing, round = [120, 120, 125]) => { const d = new Uint8ClampedArray(w * h * 4); for (let p = 0; p < w * h; p += 1) { const x = p % w; const y = Math.floor(p / w); const on = x >= 150 && x < 230 && y >= 150 && y < 192; const ink = writing && on && x > 160 && x < 220 && x % 12 < 4 && ((y > 156 && y < 168) || (y > 174 && y < 186)); d.set([...(ink ? [30, 28, 20] : on ? [235, 190, 45] : round), 255], p * 4) } return d }
  const [one, ...more] = platesIn(make(true), w, h); assert.equal(more.length, 0); assert.ok(Math.abs(one.x - 189.5) < 2 && Math.abs(one.w - 80) < 2 && Math.abs(one.slope) < 0.02)
  assert.equal(platesIn(make(false), w, h).length, 0); assert.equal(platesIn(make(true, [190, 30, 25]), w, h).length, 0)
})
test('a lamp or a sticker is too small to be the plate of its car', () => { assert.ok(plateSized(38, 430)); assert.ok(plateSized(53, 470)); assert.ok(!plateSized(13, 600)) })
test('facts and features get the right little icon', () => {
  for (const [text, icon] of [['93,039 km.', 'mileage'], ['Heated seats.', 'seat'], ['360° camera.', 'camera'], ['Alloy wheels.', 'wheel'], ['Sunroof.', 'sun'], ['Apple CarPlay', 'screen'], ['K299,000.', 'tag'], ['Zambian registered.', 'paper'], ['Climate control', 'air']]) assert.equal(iconFor(text), icon, text)
  assert.equal(iconFor('Take a look.'), ''); assert.ok(Object.values(ICONS).every((d) => /^M[\d.\s,MLHVAaCcSsZzhvlm-]+$/.test(d)))
})
test('each feature stands over its own photo, best first, and every other one is listed', () => {
  const spot = { x: 0.3, y: 0.4, w: 0.2, h: 0.1 }; const names = ['Alloy wheels', 'Sunroof', 'Touchscreen']
  const m = { ...match, features: [{ feature: 'Touchscreen', photo: 3, sure: 'yes', spot }, { feature: 'Alloy wheels', photo: 1, sure: 'yes', spot }, { feature: 'Leather seats', photo: 4, sure: 'yes' }, { feature: 'Sunroof', photo: -1, sure: 'no' }] }
  const listed = [...names, 'Leather seats', 'Bluetooth', 'Climate control (to confirm)', 'Airbags', 'Tow bar', 'Fog lights', 'Spare key']
  const s = roomScenes({ v, title: 'x', price: 'K1', images, match: m, listed, weight: (f) => (f === 'Leather seats' ? 1 : 2), id }); const at = (f) => s.find((x) => x.line === `${f}.`)
  assert.equal(at('Alloy wheels').shot, 'side'); assert.deepEqual(at('Touchscreen').spot, spot); assert.equal(at('Leather seats').spot, null)
  assert.ok(s.indexOf(at('Leather seats')) < s.indexOf(at('Touchscreen'))); assert.equal(at('Leather seats').say, 'Inside: leather seats.')
  const lists = s.filter((x) => x.shot === 'list'); assert.deepEqual(lists.flatMap((x) => x.line.split('\n')), ['Sunroof.', 'Bluetooth.', 'Airbags.', 'Tow bar.', 'Fog lights.', 'Spare key.']); assert.ok(lists.every((x) => x.line.split('\n').length === 3))
  const short = roomCut(s, 7); assert.equal(short.length, 7); assert.ok(short.some((x) => x.spot) && short.at(-1).shot === 'rear')
})
test('the photo check gives a sensible place for each feature, or none', async () => {
  const { safeSpot } = await import('../netlify/functions/ai-assist.js')
  assert.deepEqual(safeSpot({ left: 100, top: 200, right: 300, bottom: 400 }), { x: 0.2, y: 0.3, w: 0.2, h: 0.2 }); for (const b of [null, {}, { left: 0, top: 0, right: 0, bottom: 0 }, { left: 500, top: 0, right: 100, bottom: 900 }, { left: 0, top: 0, right: 5000, bottom: 90 }]) assert.equal(safeSpot(b), null)
})
test('the ring is only for what a buyer could miss', () => {
  const spot = { x: 0.5, y: 0.5, w: 0.1, h: 0.1 }; const ring = (line, more = {}) => wantsRing({ line, spot, ...more })
  for (const f of ['Push start.', 'Multifunction steering wheel.', 'Paddle shifters.', 'Cruise control.', 'Heated seats.', 'USB ports.', 'Parking sensors.']) assert.ok(ring(f), f)
  for (const f of ['Panoramic sunroof.', 'Panoramic roof.', 'Leather seats.', 'Alloy wheels.', 'Touchscreen.', 'LED headlights.', 'Power tailgate.']) assert.ok(!ring(f), f)
  assert.ok(ring('Leather seats.', { ring: true })); assert.ok(!ring('Push start.', { ring: false })); assert.ok(!wantsRing({ line: 'Push start.' }))
})
test('the showroom tour shows every photo whole and never points at anything', () => {
  const spot = { x: 0.7, y: 0.5, w: 0.05, h: 0.05 }; const m = { ...match, features: [{ feature: 'Navigation', photo: 3, sure: 'yes' }, { feature: 'Push start', photo: 3, sure: 'yes', spot }] }
  const s = roomScenes({ v, title: '2017 Land Rover', price: 'K550,000', images, match: m, listed: ['Navigation', 'Sunroof', 'Airbags', 'Tow bar'], tour: true, id })
  assert.ok(!s.some((x) => x.spot), 'nothing is pointed at'); assert.deepEqual([...new Set(s.map((x) => x.photo))].sort(), [...images].sort(), 'no photo is left out')
  assert.equal(s[0].say, '2017 Land Rover. 109,800 kilometres.'); assert.equal(s[1].rows[0][1], '109,800 km')
  const push = s.find((x) => x.line === 'Push start.'); assert.equal(push.say, 'Push start. Press the button and it starts. No key to turn.'); assert.equal(push.sub, 'Press the button and it starts. No key to turn.'); assert.ok(push.look)
  assert.deepEqual([...s.filter((x) => x.shot === 'list').flatMap((x) => x.line.split('\n'))].sort(), ['Airbags.', 'Navigation.', 'Sunroof.', 'Tow bar.'], 'what no photo shows is still named')
  assert.equal(s.at(-1).say, 'Zambian registered. 550,000 kwacha.'); assert.equal(roomCut(s, 6).length, 6)
})
test('a feature is only named over a photo that can show it', () => {
  for (const [f, kind] of [['Rotary gear selector', 'seats'], ['Rotary gear selector', 'interior_rear'], ['Parking sensors', 'exterior_rear'], ['Meridian premium sound system', 'dashboard'], ['Navigation', 'dashboard'], ['Climate control', 'seats'], ['Third-row seats', 'interior_front'], ['3 USB ports', 'exterior_front'], ['Something unusual', 'seats']]) assert.ok(!belongs(f, kind), `${f} on ${kind}`)
  for (const [f, kind] of [['Rotary gear selector', 'dashboard'], ['Leather seats', 'seats'], ['Third-row seats', 'interior_rear'], ['Push start button', 'close_up'], ['Alloy wheels', 'exterior_side'], ['360-degree camera', 'dashboard']]) assert.ok(belongs(f, kind), `${f} on ${kind}`)
  const pics = Array.from({ length: 20 }, (_, i) => `https://x/${i}.jpg`); const m = { cover: 0, photos: pics.map((_, i) => ({ index: i, kind: i === 0 ? 'exterior_front' : i < 9 ? 'exterior_side' : i === 9 ? 'dashboard' : 'seats' })), features: [{ feature: 'Rotary gear selector', photo: 12, sure: 'yes', spot: { x: 0.5, y: 0.5, w: 0.1, h: 0.1 } }, { feature: 'Touchscreen', photo: 9, sure: 'yes' }] }
  const s = roomScenes({ v, title: 'x', price: 'K1', images: pics, match: m, listed: ['Rotary gear selector'], tour: true, id })
  assert.ok(s.filter((x) => x.photo === pics[12]).every((x) => !/gear/i.test(x.line))); assert.match(s.find((x) => x.shot === 'list').line, /gear selector/)
  assert.ok(s.filter((x) => x.whole).length <= 4); assert.ok(s.filter((x) => x.look || x.whole).length <= 12)
})
test('a photo in the tour keeps its shape, and most of it is on screen at once', () => {
  for (const [w, h] of [[1431, 1816], [857, 731], [1600, 900], [1080, 1920], [720, 1600]]) { const f = lookFit(w, h); assert.ok(Math.abs(f.w / f.h - w / h) < 1e-6); assert.ok(f.w >= 1079.9); assert.ok(1080 / f.w >= 0.69, `${w}x${h}`) }
})
test('the photo check says where the headlights are, and only the opening uses them', async () => {
  const { safePhotoMatch } = await import('../netlify/functions/ai-assist.js'); const box = { left: 100, top: 400, right: 250, bottom: 480 }
  assert.deepEqual(safePhotoMatch({ cover: 0, photos: [], features: [], headlights: [box, { left: 0, top: 0, right: 1000, bottom: 1000 }] }, [], 1).lamps, [{ x: 0.175, y: 0.44, w: 0.15, h: 0.08 }]); assert.equal(safePhotoMatch({ cover: 0, photos: [], features: [] }, [], 1).lamps, undefined)
  const s = roomScenes({ v, title: 'x', price: 'K1', images, match: { ...match, lamps: [{ x: 0.2, y: 0.4, w: 0.1, h: 0.1 }] }, id }); assert.deepEqual(s.filter((x) => x.lamps).map((x) => x.shot), ['dark', 'front'])
})
