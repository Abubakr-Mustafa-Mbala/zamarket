import { supabase } from './supabase'
import { tools } from './videoFinish'

// Videos given to affiliates. They are shown in the academy (Al-Halaqa); each
// affiliate downloads them there with their own link on the closing card.
// The sound can never be a file of their own choosing: what leaves ZaMarket
// has no music in it.
const BUCKET = 'share-kit'

// The caption without our own link: the academy puts each affiliate's in.
export const LINK_MARK = '{link}'
export function openCaption(text) {
  const t = String(text || '').replace(/(?:https?:\/\/)?(?:www\.)?zamarket\.shop(?:\/[^\s)]*)?/gi, LINK_MARK).trim()
  if (!t) return LINK_MARK
  if (!t.includes(LINK_MARK)) return `${t}\n\n${LINK_MARK}`
  const first = t.indexOf(LINK_MARK) + LINK_MARK.length
  return t.slice(0, first) + t.slice(first).split(LINK_MARK).join('')
}

// When the closing card starts. New videos remember it; for an older silent
// one it follows from its scenes; otherwise the team sets it.
export function cardStart(v) {
  if (v?.kit?.endAt > 0) return v.kit.endAt
  const slides = v?.spec?.script?.slides?.length; const pace = Number(v?.spec?.pace)
  if (slides && pace && !v.spec.marks?.length && slides * pace < (v.seconds || 0)) return slides * pace
  return Math.max(0.5, (v?.seconds || 6) - 5)
}
export const knowsCard = (v) => !!(v?.kit?.endAt > 0 || (v?.spec?.script?.slides?.length && v.spec.pace && !v.spec.marks?.length))

// Small enough to download on phone data, sharp enough for TikTok.
async function smaller(blob, onProgress) {
  const mb = await tools()
  const input = new mb.Input({ source: new mb.BlobSource(blob), formats: mb.ALL_FORMATS })
  const target = new mb.BufferTarget()
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const job = await mb.Conversion.init({
    input, output, showWarnings: false,
    video: { codec: 'avc', width: 720, height: 1280, fit: 'cover', bitrate: 2_800_000, allowRotationMetadata: false, forceTranscode: true, keyFrameInterval: 2 },
    audio: { codec: 'aac', bitrate: 128000 },
  })
  if (!job.isValid) throw new Error('This device could not prepare the video. Try it on a computer.')
  job.onProgress = onProgress
  await job.execute()
  const sound = !!(await input.getPrimaryAudioTrack())
  return { blob: new Blob([target.buffer], { type: 'video/mp4' }), sound }
}

async function voiceOnly(wav) {
  const mb = await tools()
  const input = new mb.Input({ source: new mb.BlobSource(wav), formats: mb.ALL_FORMATS })
  const target = new mb.BufferTarget()
  const output = new mb.Output({ format: new mb.Mp4OutputFormat({ fastStart: 'in-memory' }), target })
  const job = await mb.Conversion.init({ input, output, showWarnings: false, audio: { codec: 'aac', bitrate: 128000 } })
  if (!job.isValid) return null
  await job.execute()
  return new Blob([target.buffer], { type: 'audio/mp4' })
}

export function frameOf(blob, at, width = 480) {
  return new Promise((ok) => {
    const url = URL.createObjectURL(blob); const v = document.createElement('video')
    const done = (x) => { clearTimeout(timer); URL.revokeObjectURL(url); ok(x) }
    const timer = setTimeout(() => done(null), 8000)
    v.muted = true; v.playsInline = true; v.preload = 'auto'
    v.onloadeddata = () => { v.currentTime = Math.min(at, Math.max(0, (v.duration || 1) - 0.1)) }
    v.onseeked = () => {
      const c = document.createElement('canvas'); c.width = width; c.height = Math.round(width * (v.videoHeight / v.videoWidth || 16 / 9))
      c.getContext('2d').drawImage(v, 0, 0, c.width, c.height); c.toBlob((b) => done(b), 'image/jpeg', 0.82)
    }
    v.onerror = () => done(null); v.src = url
  })
}

const put = async (path, blob, type) => {
  const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: type, cacheControl: '31536000' })
  if (error) throw error
  return path
}

export async function giveVideo(v, { title, caption, cta, endAt }, onStage) {
  onStage?.('Making it light for phones… 0%')
  const film = await smaller(v.blob, (p) => onStage?.(`Making it light for phones… ${Math.round(p * 100)}%`))
  const voice = v.plain && v.plain !== 'silent' ? await voiceOnly(v.plain).catch(() => null) : null
  const end = v.kit?.end || v.spec?.script?.end || {}
  // A showroom video starts in the dark: its cover is the car with the lights
  // on, and its closing scene stays the showroom, with the affiliate's strip.
  const thumb = await frameOf(film.blob, end.room ? Math.max(1.2, (endAt || 10) * 0.22) : 1.2)
  const still = end.room ? await frameOf(film.blob, (v.seconds || 1) - 0.2, 720) : null
  const id = crypto.randomUUID()
  onStage?.(`Sending it (${(film.blob.size / 1048576).toFixed(1)} MB)…`)
  const file = await put(`videos/${id}.mp4`, film.blob, 'video/mp4')
  const voiceFile = voice ? await put(`videos/${id}-voice.m4a`, voice, 'audio/mp4') : null
  const pic = thumb ? await put(`videos/${id}.jpg`, thumb, 'image/jpeg') : null
  const room = still ? await put(`videos/${id}-end.jpg`, still, 'image/jpeg') : null
  const { error } = await supabase.from('share_kit').insert({
    id, kind: 'video', title: title.trim(), caption: openCaption(caption), cta: cta.trim(),
    slug: v.kind === 'market' ? null : v.slug || null,
    item_kind: ['product', 'vehicle', 'lunch', 'market'].includes(v.kind) ? v.kind : 'other',
    file, voice_file: voiceFile, thumb: pic, photo: v.kit?.photo || null,
    end_info: { title: end.title || '', price: end.price || '', foot: end.foot || '', nasheed: !!v.plain, ...(room ? { room } : {}) },
    seconds: v.seconds || 0, end_at: endAt, has_sound: film.sound,
  })
  if (error) throw error
  return id
}

// A poster without its bottom strip; the academy draws that with each
// affiliate's link. The price is kept so an old price is never shared.
export async function givePoster(blob, { title, caption, cta, slug, car, price, light, night }) {
  const id = crypto.randomUUID()
  const file = await put(`posters/${id}.jpg`, blob, 'image/jpeg')
  const { error } = await supabase.from('share_kit').insert({
    id, kind: 'poster', title: title.trim().slice(0, 140), caption: openCaption(caption), cta: cta.trim(), slug, item_kind: car ? 'vehicle' : 'product',
    file, thumb: file, end_info: { light: !!light, night: !!night, price_num: Number(price) || 0 }, has_sound: false,
  })
  if (error) throw error
  return id
}

export async function givenVideos(kind = 'video') {
  const { data, error } = await supabase.from('share_kit').select('id,title,active,created_at,thumb,seconds,cta,slug,item_kind,end_info').eq('kind', kind).order('created_at', { ascending: false }).limit(100)
  if (error) throw error
  return (data || []).map((x) => ({ ...x, pic: x.thumb ? supabase.storage.from(BUCKET).getPublicUrl(x.thumb).data.publicUrl : null }))
}
export async function showVideo(id, active) {
  const { error } = await supabase.from('share_kit').update({ active }).eq('id', id)
  if (error) throw error
}
