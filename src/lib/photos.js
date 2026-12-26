import { supabase } from './supabase'
import { makeVariants } from './img'

// Phone photos are uneven: dark rooms, different shapes. Each one keeps its
// own shape and is gently levelled; the shop's frames do the rest.

function loadImage(file) {
  const url = URL.createObjectURL(file)
  return new Promise((res, rej) => {
    const i = new Image()
    i.onload = () => { URL.revokeObjectURL(url); res(i) }
    i.onerror = () => { URL.revokeObjectURL(url); rej(new Error('Could not read that photo')) }
    i.src = url
  })
}

// The usual colour around the edges — normally the wall or table behind the item.
function edgeColour(ctx, w, h) {
  const strip = 6
  const pick = [ctx.getImageData(0, 0, w, strip), ctx.getImageData(0, h - strip, w, strip)]
  let r = 0, g = 0, b = 0, n = 0
  for (const d of pick) {
    for (let i = 0; i < d.data.length; i += 4 * 9) { r += d.data[i]; g += d.data[i + 1]; b += d.data[i + 2]; n++ }
  }
  return n ? { r: r / n, g: g / n, b: b / n } : { r: 245, g: 245, b: 245 }
}

// Lift dark phone photos a little, keeping the colours true.
// One gentle curve applied to all channels — no colour shifts, and never darkens.
function levels(ctx, w, h) {
  const img = ctx.getImageData(0, 0, w, h)
  const d = img.data
  let total = 0, sum = 0
  for (let i = 0; i < d.length; i += 4 * 5) {
    sum += d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114
    total++
  }
  if (!total) return
  const mean = sum / total
  const target = 132
  if (mean >= target - 6) return                       // bright enough already
  let gamma = Math.log(target / 255) / Math.log(Math.max(8, mean) / 255)
  gamma = Math.min(1, Math.max(0.6, gamma))            // cap how far it goes
  const map = new Uint8ClampedArray(256)
  for (let v = 0; v < 256; v++) map[v] = Math.round(255 * Math.pow(v / 255, gamma))
  for (let i = 0; i < d.length; i += 4) { d[i] = map[d[i]]; d[i + 1] = map[d[i + 1]]; d[i + 2] = map[d[i + 2]] }
  ctx.putImageData(img, 0, 0)
}

// Photos keep their own shape: no square canvas, no white or grey bands
// round the sides. Long side capped, dark photos gently brightened.
export async function tidyPhoto(file, { size = 1600, quality = 0.86 } = {}) {
  if (!file.type?.startsWith('image/')) throw new Error('Please choose a photo')
  const img = await loadImage(file)
  const scale = Math.min(1, size / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  levels(ctx, w, h)
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', quality))
  return { blob, preview: URL.createObjectURL(blob), small: Math.min(img.width, img.height) < 500, replacedBackground: false }
}

import { borderBox } from './borderBox.js'
export { borderBox }

export async function trimPhotoUrl(url, { quality = 0.88 } = {}) {
  const img = await new Promise((res, rej) => { const i = new Image(); i.crossOrigin = 'anonymous'; i.onload = () => res(i); i.onerror = () => rej(new Error('Could not load')); i.src = url + (url.includes('?') ? '&' : '?') + 'trim=1' })
  const c = document.createElement('canvas')
  c.width = img.naturalWidth; c.height = img.naturalHeight
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.drawImage(img, 0, 0)
  const box = borderBox(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height)
  if (!box) return null
  const o = document.createElement('canvas')
  o.width = box.w; o.height = box.h
  o.getContext('2d').drawImage(c, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h)
  return new Promise((res) => o.toBlob(res, 'image/jpeg', quality))
}

export async function uploadBlob(blob, { wait = false } = {}) {
  const path = `${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}.jpg`
  // Each photo's address is new and never reused, so phones can keep it for a year.
  const { error } = await supabase.storage.from('product-images').upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000' })
  if (error) throw new Error(error.message)
  // The small copies for cards and pages, made in the background: the upload
  // is done as soon as the original is stored.
  const small = makeVariants(supabase, 'product-images', path, blob).catch(() => {})
  if (wait) await small
  return supabase.storage.from('product-images').getPublicUrl(path).data.publicUrl
}

export async function uploadPhoto(file) {
  const { blob } = await tidyPhoto(file)
  return uploadBlob(blob)
}

// Keep the original next to the processed version. If our processing improves,
// we can redo it from the source rather than reprocessing a processed image.
export async function uploadWithOriginal(file, processed, { kind = 'product', quality, productId, vendorId } = {}) {
  const [url, originalUrl] = await Promise.all([
    uploadBlob(processed),
    uploadBlob(file).catch(() => null),
  ])
  try {
    await supabase.from('media_assets').insert({
      url, original_url: originalUrl, kind,
      product_id: productId || null, vendor_id: vendorId || null,
      quality: quality?.measured || {}, score: quality?.score ?? null,
    })
  } catch { /* the photo is uploaded either way; the record is a bonus */ }
  return url
}

export const PHOTO_TIPS = [
  'Shoot in daylight: near a window, or outside in shade. Never use the flash.',
  'Put the item on something plain — a white wall, a clean table, a bedsheet.',
  'Fill the frame and hold still. Take five, keep the sharpest.',
  'Wipe the lens first. That alone fixes most blurry photos.',
  'Show the front, the back, the label, and anything a buyer would ask about.',
]

// Vehicle photos keep their own shape. A car is wide; squaring it would add
// grey bands above and below. Long side capped at 1600px, gently brightened.
export async function uploadVehiclePhoto(file, { long = 1600, quality = 0.86 } = {}) {
  if (!file.type?.startsWith('image/')) throw new Error('Please choose a photo')
  const img = await loadImage(file)
  const scale = Math.min(1, long / Math.max(img.width, img.height))
  const w = Math.max(1, Math.round(img.width * scale))
  const h = Math.max(1, Math.round(img.height * scale))
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  const ctx = c.getContext('2d', { willReadFrequently: true })
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, w, h)
  levels(ctx, w, h)
  const blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', quality))
  return uploadWithOriginal(file, blob, { kind: 'product' })
}
