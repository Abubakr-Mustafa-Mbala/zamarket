import { test } from 'node:test'
import assert from 'node:assert/strict'

globalThis.AudioBuffer ??= class {
  constructor({ length, numberOfChannels, sampleRate }) { Object.assign(this, { length, numberOfChannels, sampleRate, duration: length / sampleRate }); this.d = Array.from({ length: numberOfChannels }, () => new Float32Array(length)) }
  getChannelData(i) { return this.d[i] }
}
const { duckUnder, duckAt, speechParts, DUCK } = await import('../src/lib/studioVoice.js')

const R = 16000
// Words of a third of a second with small gaps, between the given seconds.
function voice(parts, seconds, noise = 0) {
  const b = new AudioBuffer({ length: seconds * R, numberOfChannels: 1, sampleRate: R }); const d = b.getChannelData(0); let n = 7
  for (let i = 0; i < d.length; i += 1) { n = (n * 16807) % 2147483647; d[i] = noise * ((n / 1073741823) - 1) }
  for (const [a, z] of parts) for (let t = a; t < z; t += 0.42) for (let i = 0; i < 0.32 * R; i += 1) d[Math.floor(t * R) + i] += 0.25 * Math.sin(Math.PI * i / (0.32 * R)) * Math.sin(i * 0.09)
  return b
}
function nasheed(seconds, loud) { const b = new AudioBuffer({ length: seconds * R, numberOfChannels: 2, sampleRate: R }); for (let c = 0; c < 2; c += 1) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i += 1) d[i] = loud * Math.sin(i * 0.2) } return b }
const level = (x, a, z) => { let s = 0; for (let i = Math.floor(a * R); i < z * R; i += 1) s += x[i] * x[i]; return 10 * Math.log10(s / ((z - a) * R)) }
const only = (v, n) => { const o = duckUnder(v, n).getChannelData(0); const d = v.getChannelData(0); return o.map((x, i) => x - d[i]) }

test('the nasheed sits far under the words, however loud its file is', () => {
  const v = voice([[3, 8]], 16)
  const a = only(v, nasheed(16, 0.5)); const b = only(v, nasheed(16, 0.05))
  const say = level(v.getChannelData(0), 3, 8)
  assert.ok(say - level(a, 4, 7) > 15, `${say - level(a, 4, 7)}`)
  assert.ok(Math.abs(level(a, 4, 7) - level(b, 4, 7)) < 1.5)
  assert.ok(level(a, 13, 15) - level(a, 4, 7) > 10, 'and comes back when the voice stops')
  assert.ok(level(a, 13, 15) < say + 1, 'never louder than the voice')
})

test('a breath between sentences keeps it down; it moves smoothly', () => {
  const { parts } = speechParts(voice([[2, 5], [6.2, 9]], 14).getChannelData(0), R)
  assert.equal(parts.length, 1)
  let last = duckAt(parts, 0)
  for (let t = 0; t < 14; t += 0.1) { const k = duckAt(parts, t); assert.ok(Math.abs(k - last) * (DUCK.under - DUCK.rest) < 3.2, `at ${t}`); last = k }
  assert.equal(duckAt(parts, parts[0][0]), 1, 'already down at the first word')
})

test('room noise and ticks are not someone speaking', () => {
  const v = voice([[4, 7]], 12, 0.004); const d = v.getChannelData(0)
  for (let k = 0; k < 6; k += 1) for (let i = 0; i < 0.03 * R; i += 1) d[Math.floor((0.5 + k * 0.4) * R) + i] += 0.2 * Math.sin(i)
  const { parts } = speechParts(d, R)
  assert.equal(parts.length, 1); assert.ok(Math.abs(parts[0][0] - 4) < 0.2)
  assert.deepEqual(speechParts(new Float32Array(R * 3), R).parts, [])
})
