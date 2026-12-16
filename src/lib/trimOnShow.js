// Older product photos were saved on a white square, so tall or wide photos
// carry white strips down their sides. Until every stored file is cleaned,
// each photo is checked as it appears: if it has flat strips round it, the
// strips are cut off on this device and the clean photo is shown instead.
// The page background then shows round the photo, never white.
import { borderBox } from './borderBox.js'

const OURS = /\/storage\/v1\/object\/public\/product-images\//
const SMALL = /\/storage\/v1\/object\/public\/product-images\/v\/\d+\//
const done = new Map() // url -> clean object URL, or '' when nothing to cut
const queue = []
let running = 0

async function clean(url) {
  if (done.has(url)) return done.get(url)
  const blob = await fetch(url).then((r) => (r.ok ? r.blob() : null)).catch(() => null)
  if (!blob) { done.set(url, ''); return '' }
  const bmp = await createImageBitmap(blob).catch(() => null)
  if (!bmp) { done.set(url, ''); return '' }
  // Look at a small copy (quick), then cut the full-size photo.
  const k = Math.min(1, 240 / Math.max(bmp.width, bmp.height))
  const sw = Math.max(1, Math.round(bmp.width * k)), sh = Math.max(1, Math.round(bmp.height * k))
  const s = document.createElement('canvas'); s.width = sw; s.height = sh
  const sx = s.getContext('2d', { willReadFrequently: true }); sx.drawImage(bmp, 0, 0, sw, sh)
  const box = borderBox(sx.getImageData(0, 0, sw, sh).data, sw, sh)
  if (!box) { done.set(url, ''); return '' }
  const pad = 1 // stay just inside the photo so no white hairline is left
  const x = Math.round((box.x + pad) / k), y = Math.round((box.y + pad) / k)
  const w = Math.round((box.w - pad * 2) / k), h = Math.round((box.h - pad * 2) / k)
  const c = document.createElement('canvas'); c.width = w; c.height = h
  c.getContext('2d').drawImage(bmp, x, y, w, h, 0, 0, w, h)
  const out = await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.9))
  const u = out ? URL.createObjectURL(out) : ''
  done.set(url, u)
  return u
}

function pump() {
  while (running < 3 && queue.length) {
    const img = queue.shift()
    const url = img.dataset.zmSrc
    running++
    clean(url).then((u) => { if (u && img.dataset.zmSrc === url) { img.dataset.zmTrimmed = '1'; img.src = u } })
      .finally(() => { running--; pump() })
  }
}

function look(img) {
  if (!(img instanceof HTMLImageElement)) return
  // The same <img> is reused when a gallery moves to the next photo, so the
  // check is made for every new photo, not once per element.
  const src = img.currentSrc || img.src
  if (!OURS.test(src) || src.startsWith('blob:')) return
  // Small copies were trimmed when they were made: nothing to check or fetch.
  if (SMALL.test(src)) return
  if (done.has(src)) { const u = done.get(src); if (u) { img.dataset.zmTrimmed = '1'; img.src = u } return }
  img.dataset.zmSrc = src
  queue.push(img)
  pump()
}

export function startTrimOnShow() {
  if (typeof window === 'undefined' || !window.createImageBitmap || !window.fetch) return
  // Work areas show the stored photos as they are (the cleaning tool fixes the files).
  document.addEventListener('load', (e) => {
    if (e.target?.tagName !== 'IMG') return
    if (/^\/(admin|vendor|sell|marketing)(\/|$)/.test(location.pathname)) return
    look(e.target)
  }, true)
}
