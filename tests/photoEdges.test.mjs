import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync('src/lib/photos.js', 'utf8')
const borderBox = new Function(`${src.slice(src.indexOf('export function borderBox')).replace('export function borderBox', 'function borderBox').split('\nexport async function trimPhotoUrl')[0]}; return borderBox`)()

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
  assert.doesNotMatch(src.slice(src.indexOf('export async function tidyPhoto'), src.indexOf('export function borderBox')), /fillRect/)
})
