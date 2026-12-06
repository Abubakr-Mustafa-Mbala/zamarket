import { askAssist } from './aiAssist'
import { voiceGroups } from './voiceGroups.js'
import { layVoice, pcmToFloat, wav } from './aiVoiceLayout'

// An AI voice reads the video's script: one clip per scene, then the video is
// built around it exactly like a voice you recorded yourself (each scene shows
// while its line is read, as if you had tapped Next at the end of each line).

export const AI_VOICES = [
  ['marin', 'Female · warm'],
  ['cedar', 'Male · deep'],
  ['coral', 'Female · bright'],
  ['ash', 'Male · clear'],
]
export const AI_TONES = [['warm', 'Warm'], ['energetic', 'Energetic'], ['calm', 'Calm']]

const cache = new Map()



// How each line should feel: from the scene's own mood, or guessed from what
// it says (a question, the price, a promise), so the voice is not flat.
export function moodFor(slide, i, last) {
  if (slide?.mood) return slide.mood
  const t = `${slide?.kicker || ''} ${slide?.line || ''} ${slide?.say || ''}`
  if (last) return 'inviting'
  if (/nothing to lose|free|guarantee|refund|taste .* first|no risk/i.test(t)) return 'reassuring'
  if (slide?.type === 'offer' || /\bK\s?\d|kwacha|percent|% off|price/i.test(t)) return 'excited'
  if (i === 0 && /\?/.test(slide?.say || '')) return 'empathetic'
  if (/\?$/.test(String(slide?.say || '').trim())) return 'curious'
  return ''
}

// The finished voice-over for a script: { audio (a WAV file), marks,
// duration, unsure (lines the voice may not have read exactly) }.
export async function aiVoiceOver(script, voice, tone) {
  const lines = [...script.slides.map((x) => x.say || ''), script.endSay || '']
  const moods = [...script.slides.map((x, i) => moodFor(x, i, false)), 'inviting']
  const key = JSON.stringify([voice, tone, lines, moods])
  if (cache.has(key)) return cache.get(key)
  // Long scripts (a car with many photos) go in small groups, so no single
  // request is too long for the server or too big to send back.
  const groups = voiceGroups(lines)
  const parts = await Promise.all(groups.map(([from, to]) => askAssist({ task: 'voice', voice, tone, lines: lines.slice(from, to), moods: moods.slice(from, to) })))
  const r = { rate: parts[0].rate, clips: parts.flatMap((x) => x.clips) }
  const clips = r.clips.map((c) => pcmToFloat(c.pcm))
  const { samples, marks, duration } = layVoice(clips, r.rate, script.slides.length)
  const out = { audio: wav(samples, r.rate), marks, duration, unsure: r.clips.map((c, i) => (c.ok ? -1 : i)).filter((i) => i >= 0) }
  cache.set(key, out)
  return out
}
