// Makes a voice recorded on a phone sound like a voice-over: close, warm and
// even, instead of thin and roomy.
//
// Why a phone recording sounds like a phone: the browser treats the mic as a
// phone call (echo cancelling and automatic volume pumping, which make the
// voice thin and wobbly), the room echo and hiss sit between the words, and
// the level goes up and down. So:
//   1. record without the call processing (MIC below), keeping only the
//      background-noise reduction;
//   2. afterwards, quiet the room between phrases (a soft gate), take out the
//      rumble and the "boxy" room sound, add warmth and clarity, even the
//      level out (compressor), and bring it to a steady, loud-enough volume.
// The timing is never changed, so the scenes stay where you tapped Next.

export const MIC = { echoCancellation: false, autoGainControl: false, noiseSuppression: true, channelCount: 1, sampleRate: 48000 }

// Asks for the clean mic; falls back to whatever the phone gives.
export async function openMic() {
  try { return await navigator.mediaDevices.getUserMedia({ audio: MIC }) } catch (e) {
    if (/NotAllowed|Permission|Security/i.test(e.name || e.message)) throw e
    return navigator.mediaDevices.getUserMedia({ audio: true })
  }
}

const db = (x) => 10 ** (x / 20)

// The sound shaping, the same in the finished video and while recording live.
function chain(ctx, input) {
  const f = (type, freq, gain = 0, Q = 0.7) => { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = freq; b.gain.value = gain; b.Q.value = Q; return b }
  const steps = [
    f('highpass', 85, 0, 0.7), // handling noise and rumble
    f('lowshelf', 180, 2.5), // warmth, as if closer to the mic
    f('peaking', 380, -3, 1.1), // the boxy room sound
    f('peaking', 3200, 3, 0.9), // clear, easy to understand
    f('peaking', 6800, -1.5, 3), // softer "s" sounds
    f('highshelf', 10000, 1.5), // a little air
  ]
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -24; comp.knee.value = 8; comp.ratio.value = 3.5; comp.attack.value = 0.005; comp.release.value = 0.16
  const makeup = ctx.createGain(); makeup.gain.value = db(6)
  const limit = ctx.createDynamicsCompressor()
  limit.threshold.value = -3; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.001; limit.release.value = 0.08
  let node = input
  for (const s of [...steps, comp, makeup, limit]) { node.connect(s); node = s }
  return node
}

// Quiets the room between phrases: windows clearly below the speech level are
// turned down smoothly (never to silence, which sounds unnatural).
function gate(data, rate) {
  const win = Math.round(rate * 0.01)
  const n = Math.ceil(data.length / win)
  const lv = new Float32Array(n)
  for (let w = 0; w < n; w += 1) {
    let s = 0; const a = w * win; const b = Math.min(data.length, a + win)
    for (let i = a; i < b; i += 1) s += data[i] * data[i]
    lv[w] = Math.sqrt(s / Math.max(1, b - a))
  }
  const sorted = Array.from(lv).sort((x, y) => x - y)
  const floor = sorted[Math.floor(n * 0.1)] || 0
  const speech = sorted[Math.floor(n * 0.9)] || 0
  if (!speech || speech < floor * 3) return // no clear gap between room and voice: leave it
  const open = Math.max(floor * 2.5, speech * 0.08)
  const target = new Float32Array(n)
  // Open a little before and after each word so nothing is clipped.
  for (let w = 0; w < n; w += 1) if (lv[w] > open) for (let k = Math.max(0, w - 4); k <= Math.min(n - 1, w + 18); k += 1) target[k] = 1
  let g = 1
  for (let w = 0; w < n; w += 1) {
    const want = target[w] ? 1 : 0.3
    g += (want - g) * (want > g ? 0.6 : 0.08)
    const a = w * win; const b = Math.min(data.length, a + win)
    for (let i = a; i < b; i += 1) data[i] *= g
  }
}

const rms = (d) => { let s = 0; let c = 0; for (let i = 0; i < d.length; i += 4) { if (Math.abs(d[i]) > 0.003) { s += d[i] * d[i]; c += 1 } } return c ? Math.sqrt(s / c) : 0 }

// The finished voice, for the video.
export async function studioVoice(buffer) {
  const rate = buffer.sampleRate
  const mono = new Float32Array(buffer.length)
  for (let c = 0; c < buffer.numberOfChannels; c += 1) { const d = buffer.getChannelData(c); for (let i = 0; i < d.length; i += 1) mono[i] += d[i] / buffer.numberOfChannels }
  // A steady starting level, so quiet and loud recordings come out the same.
  const level = rms(mono)
  if (level) { const k = Math.min(12, db(-20) / level); for (let i = 0; i < mono.length; i += 1) mono[i] *= k }
  gate(mono, rate)
  const ctx = new OfflineAudioContext(1, mono.length, rate)
  const src = ctx.createBufferSource()
  const inBuf = ctx.createBuffer(1, mono.length, rate); inBuf.copyToChannel(mono, 0)
  src.buffer = inBuf
  chain(ctx, src).connect(ctx.destination)
  src.start(0)
  const out = await ctx.startRendering()
  // Loud and clear like other videos (about −16 dB), never clipping.
  const d = out.getChannelData(0)
  let peak = 0; for (let i = 0; i < d.length; i += 1) peak = Math.max(peak, Math.abs(d[i]))
  const r = rms(d)
  if (r && peak) { const k = Math.min(db(-16) / r, db(-1) / peak); for (let i = 0; i < d.length; i += 1) d[i] *= k }
  return out
}

// A nasheed played softly under the voice: the voice stays in front.
export function mixUnder(voice, bed, level = 0.14) {
  const rate = voice.sampleRate
  const ctx = new OfflineAudioContext(2, voice.length, rate)
  const v = ctx.createBufferSource(); v.buffer = voice
  const b = ctx.createBufferSource(); b.buffer = bed
  const g = ctx.createGain(); g.gain.value = level
  v.connect(ctx.destination); b.connect(g).connect(ctx.destination)
  v.start(0); b.start(0)
  return ctx.startRendering()
}

// While recording the slower way (the screen is recorded live): the same
// shaping on the live mic. Returns the stream to record and a stop function.
export function liveStudio(stream) {
  try {
    const ctx = new AudioContext()
    const out = ctx.createMediaStreamDestination()
    chain(ctx, ctx.createMediaStreamSource(stream)).connect(out)
    return { stream: out.stream, stop: () => ctx.close().catch(() => {}) }
  } catch { return { stream, stop: () => {} } }
}

// ---- a nasheed under a voice ----
// A nasheed is itself a voice, so two people talking at once is just noise.
// While someone speaks (you or the AI voice) it sits far under the words; when
// they stop for a while it comes back. Nothing jumps:
//   * the volumes are set from how loud THIS voice and THIS nasheed are, so a
//     loud file and a quiet file end up the same;
//   * it starts going down just before the first word, so no word is covered;
//   * a short breath between sentences keeps it down (no up and down);
//   * it moves in decibels along an S-shaped curve, which is what the ear hears
//     as smooth.
export const DUCK = { under: 20, rest: 5, before: 1, hold: 0.5, back: 2.2, breath: 2.4 }

const windowsOf = (v, step) => {
  const n = Math.ceil(v.length / step); const lv = new Float32Array(n)
  for (let w = 0; w < n; w += 1) { let s = 0; const a = w * step; const b = Math.min(v.length, a + step); for (let i = a; i < b; i += 1) s += v[i] * v[i]; lv[w] = Math.sqrt(s / Math.max(1, b - a)) }
  return lv
}
const loudness = (lv, on) => { let s = 0; let c = 0; for (const x of lv) if (x > on) { s += x * x; c += 1 } return c ? Math.sqrt(s / c) : 0 }

// Where someone is speaking: [[from, to], …] in seconds, with the short
// breaths between sentences counted as speaking.
export function speechParts(v, rate, breath = DUCK.breath) {
  const step = Math.round(rate * 0.02); const lv = windowsOf(v, step)
  const sorted = Array.from(lv).sort((a, b) => a - b); const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] || 0
  const top = at(0.95)
  const on = Math.max(0.006, top * 0.1, Math.min(at(0.1) * 2.5, top * 0.3))
  const runs = []
  for (let w = 0; w < lv.length; w += 1) if (lv[w] > on) { const r = runs[runs.length - 1]; if (r && w - r[1] <= 8) r[1] = w + 1; else runs.push([w, w + 1]) }
  const out = []
  // A tick or a pop (under a tenth of a second) is not someone speaking.
  for (const [a, b] of runs) { if (b - a < 5) continue; const s = a * 0.02; const e = b * 0.02; const l = out[out.length - 1]; if (l && s - l[1] < breath) l[1] = e; else out.push([s, e]) }
  return { parts: out, level: loudness(lv, on) }
}

const smooth = (x) => { const k = Math.max(0, Math.min(1, x)); return k * k * k * (k * (k * 6 - 15) + 10) }
// How far down it is at a moment: 1 while speaking, 0 when it is back up.
export function duckAt(parts, t, d = DUCK) {
  let k = 0
  for (const [a, b] of parts) {
    if (t < a - d.before - 0.1) break
    const v = t < a ? smooth((t - (a - d.before - 0.1)) / d.before) : t <= b + d.hold ? 1 : 1 - smooth((t - b - d.hold) / d.back)
    if (v > k) k = v
  }
  return k
}

export function duckUnder(voice, bed, opts = {}) {
  const d = { ...DUCK, ...opts }
  const rate = bed.sampleRate
  const length = Math.max(bed.length, Math.round(voice.duration * rate))
  const out = new AudioBuffer({ length, numberOfChannels: 2, sampleRate: rate })
  const v = new Float32Array(length)
  // The voice, as mono at the bed's rate.
  const ratio = voice.sampleRate / rate
  for (let c = 0; c < voice.numberOfChannels; c += 1) {
    const x = voice.getChannelData(c)
    for (let i = 0; i < length; i += 1) { const j = Math.floor(i * ratio); if (j < x.length) v[i] += x[j] / voice.numberOfChannels }
  }
  const L = bed.getChannelData(0)
  const R = bed.numberOfChannels > 1 ? bed.getChannelData(1) : L
  const speech = speechParts(v, rate)
  const step = Math.round(rate * 0.02)
  const bl = windowsOf(L, step)
  const loudest = Math.max(...Array.from({ length: Math.ceil(bl.length / 5) }, (_, k) => bl[k * 5]), 0.0001)
  const nas = loudness(bl, loudest * 0.1) || 0.1
  const say = speech.parts.length ? speech.level : db(-16)
  // The nasheed's own loud moments (a chorus) are held to its usual level
  // while someone speaks: its loudness over the last second or so.
  const near = new Float32Array(bl.length); let e = nas * nas
  for (let pass = 0; pass < 2; pass += 1) for (let w = 0; w < bl.length; w += 1) { const k = pass ? bl.length - 1 - w : w; e += (bl[k] * bl[k] - e) * 0.03; near[k] = Math.max(near[k], Math.sqrt(e)) }
  const gain = new Float32Array(bl.length + 2)
  for (let w = 0; w < gain.length; w += 1) {
    const k = speech.parts.length ? duckAt(speech.parts, w * 0.02, d) : 0
    const over = Math.max(0, 20 * Math.log10((near[Math.min(w, near.length - 1)] || nas) / nas))
    gain[w] = (say / nas) * db(-(d.rest + (d.under - d.rest + Math.min(over, 9)) * k))
  }
  const oL = out.getChannelData(0); const oR = out.getChannelData(1)
  for (let i = 0; i < length; i += 1) {
    const p = i / step; const w = Math.min(gain.length - 2, Math.floor(p)); const f = Math.min(1, p - w)
    const g = gain[w] + (gain[w + 1] - gain[w]) * f
    oL[i] = v[i] + (i < bed.length ? g * L[i] : 0)
    oR[i] = v[i] + (i < bed.length ? g * R[i] : 0)
  }
  let peak = 0
  for (let i = 0; i < length; i += 1) peak = Math.max(peak, Math.abs(oL[i]), Math.abs(oR[i]))
  if (peak > 0.95) for (let i = 0; i < length; i += 1) { oL[i] *= 0.95 / peak; oR[i] *= 0.95 / peak }
  return out
}
