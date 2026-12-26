import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fillInside } from '../src/lib/showroom.js'

test('a box is filled from the colours round its edge, and the edge is untouched', () => {
  const w = 12; const h = 9; const d = new Uint8ClampedArray(w * h * 4); for (let p = 0; p < w * h; p += 1) { const x = p % w; const y = Math.floor(p / w); const edge = !x || !y || x === w - 1 || y === h - 1; d.set([edge ? 30 : 250, edge ? 30 : 250, edge ? 34 : 250, 255], p * 4) }
  const o = fillInside(d, w, h); for (let p = 0; p < w * h; p += 1) { assert.ok(Math.abs(o[p * 4] - 30) <= 1); assert.equal(o[p * 4 + 3], 255) }
})
test('the original is remembered before the listing changes, and never deleted', async () => {
  const s = await readFile(new URL('../src/lib/cleanPhotos.js', import.meta.url), 'utf8')
  assert.ok(s.indexOf("insert({ url, original_url") < s.indexOf('return swapOnListing(productId, swaps)')); assert.match(s, /known\[x\.src\] \|\| x\.src/); assert.doesNotMatch(s, /\.remove\(|\.delete\(/)
})
