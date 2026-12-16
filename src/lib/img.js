// Small copies of photos, so a phone downloads a photo the size it is shown
// at, not the 1,600-pixel original.
//
// For every photo in our storage, small copies sit next to it:
//   product-images/2026-12-08/abc.jpg          the original (kept, unchanged)
//   product-images/v/480/2026-12-08/abc.jpg.webp   for cards and lists
//   product-images/v/1080/2026-12-08/abc.jpg.webp  for the big photo on a page
// They are made when a photo is uploaded, and once for older photos from the
// admin (Settings → Speed). If a small copy is missing, the browser quietly
// falls back to the original, so nothing ever shows broken.
//
// Free: done in the uploader's browser, stored in our own storage; no paid
// image service.

import { borderBox } from './borderBox.js'

const BASE = /^(https:\/\/[^/]+\/storage\/v1\/object\/public\/(?:product-images|blog-media))\/([^?#]+?\.(?:jpe?g|png|webp))(\?[^#]*)?$/i
export const SIZES = { card: 480, big: 1080 }

// The small copy's address, or the address unchanged when it is not one of ours
// (an outside link, a trimmed preview, a photo already small, a data: URL).
export function sized(url, size = 'card') {
  const w = typeof size === 'number' ? size : SIZES[size] || SIZES.card
  if (typeof url !== 'string') return url
  const m = BASE.exec(url)
  if (!m || m[2].startsWith('v/') || (m[3] && /trim=/.test(m[3]))) return url
  return `${m[1]}/v/${w}/${m[2]}.webp`
}

// From a small copy back to its original.
export function originalOf(url) {
  const m = /^(https:\/\/[^/]+\/storage\/v1\/object\/public\/[^/]+)\/v\/\d+\/(.+?)\.webp(?:\?.*)?$/i.exec(url || '')
  return m ? `${m[1]}/${m[2]}` : null
}

// Where the small copies of a stored photo go, inside its bucket.
export const variantPath = (path, w) => `v/${w}/${path}.webp`

// If a small copy is not there (an older photo not done yet), load the
// original instead. One listener for the whole site.
let installed = false
export function installPhotoFallback() {
  if (installed || typeof document === 'undefined') return
  installed = true
  document.addEventListener('error', (e) => {
    const t = e.target
    if (!t || t.tagName !== 'IMG') return
    const o = originalOf(t.currentSrc || t.src)
    if (o && t.src !== o) { t.removeAttribute('srcset'); t.src = o }
  }, true)
}

// The white strips some older photos carry round them (they were saved on a
// white square), found on a small look at the photo. Same rule the shop used
// to apply on every phone as each photo appeared; now done once, here.
export function stripBox(bmp) {
  const k = Math.min(1, 240 / Math.max(bmp.width, bmp.height))
  const sw = Math.max(1, Math.round(bmp.width * k)), sh = Math.max(1, Math.round(bmp.height * k))
  const s = document.createElement('canvas'); s.width = sw; s.height = sh
  const sx = s.getContext('2d', { willReadFrequently: true }); sx.drawImage(bmp, 0, 0, sw, sh)
  const box = borderBox(sx.getImageData(0, 0, sw, sh).data, sw, sh)
  if (!box) return { x: 0, y: 0, w: bmp.width, h: bmp.height }
  const pad = 1
  return { x: Math.round((box.x + pad) / k), y: Math.round((box.y + pad) / k), w: Math.round((box.w - pad * 2) / k), h: Math.round((box.h - pad * 2) / k) }
}

// Resize in the browser and return the small copy (WebP where the browser can
// make it, JPEG otherwise), with any white strips cut off. Never makes a copy
// larger than the original.
export async function shrink(blob, w, quality = 0.8) {
  const bmp = await createImageBitmap(blob)
  try {
    const b = stripBox(bmp)
    // Width for the slot it fills; a very tall photo is also kept to twice that high.
    const scale = Math.min(1, w / b.w, (w * 2) / b.h)
    const cw = Math.max(1, Math.round(b.w * scale))
    const ch = Math.max(1, Math.round(b.h * scale))
    const c = document.createElement('canvas')
    c.width = cw; c.height = ch
    const ctx = c.getContext('2d')
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(bmp, b.x, b.y, b.w, b.h, 0, 0, cw, ch)
    let out = await new Promise((res) => c.toBlob(res, 'image/webp', quality))
    if (!out || out.type !== 'image/webp') out = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.82))
    return out
  } finally { bmp.close?.() }
}

// Make and store both small copies of a photo already in storage. Copies that
// already exist are left alone. Returns how many were written.
export async function makeVariants(supabase, bucket, path, blob) {
  let made = 0
  for (const w of Object.values(SIZES)) {
    const small = await shrink(blob, w)
    const { error } = await supabase.storage.from(bucket).upload(variantPath(path, w), small, { contentType: small.type, cacheControl: '31536000', upsert: false })
    if (!error) made += 1
    else if (!/exist|duplicate|409/i.test(error.message || '')) throw new Error(error.message)
  }
  return made
}
