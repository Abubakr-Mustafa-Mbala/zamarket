import { clockSwitch, sceneSeconds } from './listingVideo'

// The sound of the 12:30 opening: a clock ticking loud and clear while the
// hands run to lunchtime, then a soft whoosh as the photo rises in. Made
// right here (no recording, no music): short wooden clicks, tick and tock.

const RATE = 48000

const OPENINGS = ['clock', 'hookfood', 'hookbusy', 'mwall', 'mbig']
// Sound effects on the moments that matter later in the video, only where
// something really lands: the food (a pan sizzling, to make mouths water),
// the price reveal (a pop), the "nothing to lose" promise (a bright chime),
// a new idea sweeping in (a whoosh). Built to be heard on a phone speaker:
// no sound relies on deep bass a small speaker cannot play.
export const SFX = ['pop', 'chime', 'whoosh', 'sizzle']
export function sceneSfx(s) {
  if (!s || OPENINGS.includes(s.type)) return ''
  if (SFX.includes(s.sfx)) return s.sfx
  if (s.sfx === 'none') return ''
  if (s.type === 'offer') return 'pop'
  if (s.type === 'menu' || s.mood === 'hungry') return 'sizzle'
  if (/nothing to lose|that lunch is free|money back|refund/i.test(`${s.kicker || ''} ${s.line || ''}`)) return 'chime'
  return ''
}
export const hasOpening = (slides) => OPENINGS.includes(slides?.[0]?.type) || slides?.some((x) => x.type === 'clock' || sceneSfx(x))

// The sounds each opening plays, at moments in the scene (seconds).
function cues(s) {
  const T = clockSwitch()
  if (s.type === 'hookfood') {
    // A whoosh as the photo punches in; a deep thump as the violet line lands.
    const n1 = String(s.line || '').split(' ').length
    return [{ at: 0.001, kind: 'whoosh' }, { at: 0.3 + n1 * 0.11 + 0.12, kind: 'thump' }]
  }
  if (s.type === 'hookbusy') {
    // A clock ticks under "12:30.", a hit lands with each line, then the
    // food sweeps in with a whoosh.
    const p = (s.punch || []).slice(0, 3)
    const gap = Math.min(0.55, (T - 0.4) / Math.max(1, p.length))
    const clockFirst = /^\d{1,2}[:.]\d{2}/.test(String(p[0] || ''))
    const ticks = clockFirst ? [0.12, 0.3, 0.48].map((at, j) => ({ at, kind: j % 2 ? 'tock' : 'tick' })) : []
    return [...ticks, ...p.map((_, j) => ({ at: 0.1 + j * gap + 0.02, kind: 'thump' })), { at: T - 0.15, kind: 'whoosh' }]
  }
  if (s.type === 'clock') return [{ at: T - 0.15, kind: 'whoosh' }]
  if (s.type === 'mwall') {
    // Whoosh in; a deep hit as the violet line lands.
    const first = String((s.lines || [])[0] || '').split(' ').length
    return [{ at: 0.001, kind: 'whoosh' }, { at: 0.35 + first * 0.11 + 0.14 + 0.05, kind: 'thump' }]
  }
  if (s.type === 'mbig') {
    // A hit on each line as it lands.
    let at = 0.25; const out = []
    for (const line of s.lines || []) { out.push({ at: at + 0.03, kind: 'thump' }); at += String(line).split(' ').length * 0.08 + 0.32 }
    return out
  }
  return []
}

// When the opening's sounds fall in the finished video. `timeAt` turns video
// time into story time (with your voice, the scenes follow your voice).
export function openingMoments(slides, timeAt, length) {
  const S = sceneSeconds(); const run = clockSwitch() * 0.75
  const out = []
  let lastTick = -1; let lastScene = -1; let lastLocal = -1
  for (let t = 0; t < length; t += 1 / 240) {
    const st = timeAt(t)
    const i = Math.floor(st / S)
    const s = slides[i]
    const fx = sceneSfx(s)
    if (!s || (!OPENINGS.includes(s.type) && !fx)) { lastScene = i; continue }
    const local = st - i * S
    if (i !== lastScene) { lastTick = -1; lastLocal = -1 }
    if (fx) {
      // The whoosh as the scene sweeps in; the pop and chime as its words land.
      const at = fx === 'whoosh' || fx === 'sizzle' ? 0.001 : fx === 'pop' ? 0.32 : 0.4
      if (lastLocal < at && local >= at) out.push({ t, kind: fx })
      lastScene = i; lastLocal = local
      continue
    }
    if (s.type === 'clock') {
      const n = Math.floor(local * 5) // five ticks a second while the hands run
      if (local < run + 0.2 && n !== lastTick) { out.push({ t, kind: n % 2 ? 'tock' : 'tick' }); lastTick = n }
    }
    for (const c of cues(s)) if (lastLocal < c.at && local >= c.at) out.push({ t, kind: c.kind })
    lastScene = i; lastLocal = local
  }
  return out
}
export const clockMoments = openingMoments

function addTick(d, at, tock) {
  const start = Math.round(at * RATE)
  const len = Math.round(0.07 * RATE)
  const f = tock ? 1150 : 1650
  let prev = 0
  for (let n = 0; n < len && start + n < d.length; n += 1) {
    const x = n / RATE
    const click = Math.exp(-x / 0.006)
    const body = Math.exp(-x / 0.02)
    const noise = Math.random() * 2 - 1; const hp = noise - prev; prev = noise
    d[start + n] += 0.46 * click * Math.sin(2 * Math.PI * f * x) + 0.24 * click * hp + 0.26 * body * Math.sin(2 * Math.PI * 190 * x)
  }
}

// A bright, round "pop": the price lands.
function addPop(d, at) {
  const start = Math.round(at * RATE)
  const len = Math.round(0.2 * RATE)
  let phase = 0
  for (let n = 0; n < len && start + n < d.length; n += 1) {
    const x = n / RATE
    const f = 520 + 1500 * Math.exp(-x / 0.014) // a quick downward sweep, like a cork
    phase += 2 * Math.PI * f / RATE
    d[start + n] += 0.75 * Math.exp(-x / 0.045) * Math.sin(phase) + 0.25 * Math.exp(-x / 0.03) * Math.sin(2 * phase)
  }
}

// A clear, happy two-note chime ("ding-ding"): the promise that takes the worry away.
function addChime(d, at) {
  for (const [delay, f] of [[0, 1318.5], [0.12, 1975.5]]) {
    const start = Math.round((at + delay) * RATE)
    const len = Math.round(1.1 * RATE)
    for (let n = 0; n < len && start + n < d.length; n += 1) {
      const x = n / RATE
      const env = Math.min(1, x / 0.003) * Math.exp(-x / 0.35)
      d[start + n] += 0.36 * env * (Math.sin(2 * Math.PI * f * x) + 0.4 * Math.sin(2 * Math.PI * f * 2.01 * x) + 0.18 * Math.sin(2 * Math.PI * f * 3 * x))
    }
  }
}

// A hit as a headline lands: a punchy drum body with a bright snap on top,
// so a phone speaker plays it (deep bass alone would be silent there).
function addThump(d, at) {
  const start = Math.round(at * RATE)
  const len = Math.round(0.35 * RATE)
  let phase = 0; let prev = 0
  for (let n = 0; n < len && start + n < d.length; n += 1) {
    const x = n / RATE
    const f = 120 + 160 * Math.exp(-x / 0.03) // pitch falls fast, like a drum
    phase += 2 * Math.PI * f / RATE
    const noise = Math.random() * 2 - 1; const hp = noise - prev; prev = noise
    d[start + n] += 0.7 * Math.exp(-x / 0.09) * (Math.sin(phase) + 0.45 * Math.sin(2 * phase) + 0.2 * Math.sin(3 * phase)) + 0.45 * Math.exp(-x / 0.012) * hp
  }
}

// Air rushing past: noise through a band that sweeps up and back.
function addWhoosh(d, at) {
  const start = Math.round(at * RATE)
  const len = Math.round(0.6 * RATE)
  let lp = 0; let lp2 = 0
  for (let n = 0; n < len && start + n < d.length; n += 1) {
    const k = n / len
    const cut = 0.04 + 0.32 * Math.sin(Math.PI * Math.min(1, k * 1.2)) // the band opens, then closes
    const noise = Math.random() * 2 - 1
    lp += cut * (noise - lp)
    lp2 += 0.03 * (lp - lp2) // take away the rumble
    d[start + n] += 1.5 * Math.sin(Math.PI * k) ** 1.5 * (lp - lp2)
  }
}

// A pan sizzling: bright hiss with little oil crackles, fading in and out
// (about two seconds), on the food scenes.
function addSizzle(d, at) {
  const start = Math.round(at * RATE)
  const len = Math.round(2.2 * RATE)
  let prev = 0; let hp = 0; let crackle = 0
  for (let n = 0; n < len && start + n < d.length; n += 1) {
    const x = n / RATE
    const env = Math.min(1, x / 0.35) * Math.min(1, (2.2 - x) / 0.7)
    const noise = Math.random() * 2 - 1
    hp = 0.85 * (hp + noise - prev); prev = noise // keep only the bright part
    if (Math.random() < 0.0016) crackle = 0.3 + Math.random() * 0.3
    crackle *= 0.992
    d[start + n] += env * (0.16 * hp + crackle * (Math.random() * 2 - 1))
  }
}

// The opening's sounds as a track of the video's length (null if none).
export function openingTrack(slides, timeAt, length) {
  const moments = openingMoments(slides, timeAt, length)
  if (!moments.length) return null
  const buf = new AudioBuffer({ length: Math.ceil(length * RATE), numberOfChannels: 1, sampleRate: RATE })
  const d = buf.getChannelData(0)
  for (const m of moments) {
    if (m.kind === 'tick' || m.kind === 'tock') addTick(d, m.t, m.kind === 'tock')
    else if (m.kind === 'thump') addThump(d, m.t)
    else if (m.kind === 'pop') addPop(d, m.t)
    else if (m.kind === 'chime') addChime(d, m.t)
    else if (m.kind === 'sizzle') addSizzle(d, m.t)
    else addWhoosh(d, m.t)
  }
  // Soft-limit where sounds overlap, so they stay loud but never crackle.
  for (let i = 0; i < d.length; i += 1) if (d[i] > 0.6 || d[i] < -0.6) d[i] = Math.tanh(d[i])
  return buf
}
export const clockTrack = openingTrack

// Voice (with any nasheed under it) and the ticking together, never clipping.
export async function mixTracks(tracks, length) {
  const list = tracks.filter(Boolean)
  if (list.length < 2) return list[0] || null
  const ctx = new OfflineAudioContext(2, Math.ceil(length * RATE), RATE)
  const limit = ctx.createDynamicsCompressor()
  limit.threshold.value = -2; limit.knee.value = 0; limit.ratio.value = 20; limit.attack.value = 0.001; limit.release.value = 0.06
  limit.connect(ctx.destination)
  for (const b of list) { const s = ctx.createBufferSource(); s.buffer = b; s.connect(limit); s.start(0) }
  const out = await ctx.startRendering()
  let peak = 0
  for (let c = 0; c < out.numberOfChannels; c += 1) for (const x of out.getChannelData(c)) peak = Math.max(peak, Math.abs(x))
  if (peak > 0.95) for (let c = 0; c < out.numberOfChannels; c += 1) { const d = out.getChannelData(c); for (let i = 0; i < d.length; i += 1) d[i] *= 0.95 / peak }
  return out
}

// "Listen": the opening's sound on its own, once.
export async function playOpening(scene = { type: 'clock' }) {
  const S = sceneSeconds()
  const buf = openingTrack([scene], (t) => t, Math.min(S, clockSwitch() + 0.9))
  const A = window.AudioContext || window.webkitAudioContext
  if (!buf || !A) return
  const ctx = new A()
  const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination); s.start()
  s.onended = () => ctx.close().catch(() => {})
}
export const playClock = () => playOpening()

// "Play with sound": every sound effect of the whole video, in time with the
// preview (which restarts from the beginning). Returns a stop function.
export function playEffects(slides, length) {
  const buf = openingTrack(slides, (t) => t, length)
  const A = window.AudioContext || window.webkitAudioContext
  if (!buf || !A) return () => {}
  const ctx = new A()
  const s = ctx.createBufferSource(); s.buffer = buf; s.connect(ctx.destination); s.start()
  s.onended = () => ctx.close().catch(() => {})
  return () => { try { s.stop() } catch { /* ignore */ } ctx.close().catch(() => {}) }
}
