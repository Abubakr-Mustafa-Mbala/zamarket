// Lifts a product out of its photo, on this device: nothing is uploaded and
// nothing is paid for. A photo on white keeps its glass and shadows and is
// laid on the poster as it is; any other photo goes through a small model
// (U²-Net p, Apache 2.0) that is downloaded once.
const N = 320
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c }
const read = (c) => c.getContext('2d', { willReadFrequently: true })

export function loadPhoto(url) {
  return new Promise((ok, no) => {
    const i = new Image(); i.crossOrigin = 'anonymous'
    i.onload = () => { const k = Math.min(1, 1500 / Math.max(i.naturalWidth, i.naturalHeight)); const c = canvas(i.naturalWidth * k, i.naturalHeight * k); read(c).drawImage(i, 0, 0, c.width, c.height); ok(c) }
    i.onerror = () => no(new Error('That photo did not load. Check the internet and try again.')); i.src = url
  })
}
export function cropTo(c, r) {
  if (!r) return c
  const o = canvas(r.w * c.width, r.h * c.height); read(o).drawImage(c, r.x * c.width, r.y * c.height, r.w * c.width, r.h * c.height, 0, 0, o.width, o.height); return o
}

// Which pieces belong to the product: the biggest one, and any other that is
// at least `keep` of its size. on: 0/1 per pixel → 0/1 per pixel.
export function mainPieces(on, w, h, keep = 0.3) {
  const id = new Int32Array(w * h); const sizes = [0]; const stack = []
  for (let s = 0; s < id.length; s += 1) {
    if (!on[s] || id[s]) continue
    const n = sizes.length; let count = 0; stack.push(s); id[s] = n
    while (stack.length) {
      const p = stack.pop(); count += 1; const x = p % w
      if (x > 0 && on[p - 1] && !id[p - 1]) { id[p - 1] = n; stack.push(p - 1) }
      if (x < w - 1 && on[p + 1] && !id[p + 1]) { id[p + 1] = n; stack.push(p + 1) }
      if (p >= w && on[p - w] && !id[p - w]) { id[p - w] = n; stack.push(p - w) }
      if (p + w < id.length && on[p + w] && !id[p + w]) { id[p + w] = n; stack.push(p + w) }
    }
    sizes.push(count)
  }
  const most = Math.max(...sizes); return Uint8Array.from(id, (n) => (n && sizes[n] >= most * keep ? 1 : 0))
}
export function grow(on, w, h, r) {
  let a = on
  for (let k = 0; k < r; k += 1) { const b = Uint8Array.from(a); for (let p = 0; p < a.length; p += 1) if (a[p]) { const x = p % w; if (x > 0) b[p - 1] = 1; if (x < w - 1) b[p + 1] = 1; if (p >= w) b[p - w] = 1; if (p + w < a.length) b[p + w] = 1 } a = b }
  return a
}
export function boxOf(on, w, h) {
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let p = 0; p < on.length; p += 1) if (on[p]) { const x = p % w; const y = (p - x) / w; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
  return x1 < 0 ? null : { x: x0 / w, y: y0 / h, w: (x1 - x0 + 1) / w, h: (y1 - y0 + 1) / h }
}
const small = (c, w, h) => { const s = canvas(w, h); const x = read(s); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, w, h); return x.getImageData(0, 0, w, h).data }

export function isOnWhite(data, w, h) {
  let edge = 0; let white = 0
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) if (x < 3 || y < 3 || x >= w - 3 || y >= h - 3) { const p = (y * w + x) * 4; edge += 1; if (Math.min(data[p], data[p + 1], data[p + 2]) > 240) white += 1 }
  return white / edge > 0.68
}

function fromWhite(c) {
  const w = 300; const h = Math.max(1, Math.round(300 * c.height / c.width)); const d = small(c, w, h)
  const on = new Uint8Array(w * h); for (let p = 0; p < on.length; p += 1) on[p] = Math.min(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]) < 236 ? 1 : 0
  const main = mainPieces(grow(on, w, h, 2), w, h); const b = boxOf(main, w, h); if (!b) return null
  // Everything that is not the product becomes pure white, which disappears on the poster.
  const m = canvas(w, h); const mx = read(m); const md = mx.createImageData(w, h); const wide = grow(main, w, h, 2); for (let p = 0; p < wide.length; p += 1) md.data[p * 4 + 3] = wide[p] ? 255 : 0; mx.putImageData(md, 0, 0)
  const o = canvas(c.width, c.height); const x = read(o); x.drawImage(m, 0, 0, o.width, o.height); x.globalCompositeOperation = 'source-in'; x.drawImage(c, 0, 0); x.globalCompositeOperation = 'destination-over'; x.fillStyle = '#fff'; x.fillRect(0, 0, o.width, o.height)
  const img = x.getImageData(0, 0, o.width, o.height); const q = img.data; for (let p = 0; p < q.length; p += 4) if (Math.min(q[p], q[p + 1], q[p + 2]) > 246) { q[p] = 255; q[p + 1] = 255; q[p + 2] = 255 } x.putImageData(img, 0, 0)
  const t = cropTo(o, b); return { canvas: t, w: t.width, h: t.height, mode: 'multiply' }
}

let engine
async function getEngine(onStage) {
  engine ||= (async () => {
    onStage?.('Getting the cutting tool ready (only the first time)…')
    const [ort, wasm, glue, model] = await Promise.all([import('onnxruntime-web/wasm'), import('../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm?url'), import('../../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs?url'), import('../assets/poster/cutout.onnx?url')])
    ort.env.wasm.numThreads = 1; ort.env.wasm.wasmPaths = { wasm: wasm.default, mjs: glue.default }
    const bytes = await fetch(model.default).then((r) => { if (!r.ok) throw new Error('net'); return r.arrayBuffer() })
    return { ort, session: await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] }) }
  })().catch((e) => { console.warn('[cut out]', e); engine = null; throw new Error('The cutting tool did not load. Check the internet and try again, or use Full photo.') })
  return engine
}
async function see(c, onStage) {
  const { ort, session } = await getEngine(onStage); onStage?.('Cutting the product out…')
  const d = small(c, N, N); let top = 1; for (let p = 0; p < d.length; p += 1) if (p % 4 !== 3 && d[p] > top) top = d[p]
  const f = new Float32Array(3 * N * N); const mean = [0.485, 0.456, 0.406]; const dev = [0.229, 0.224, 0.225]
  for (let p = 0; p < N * N; p += 1) for (let k = 0; k < 3; k += 1) f[k * N * N + p] = (d[p * 4 + k] / top - mean[k]) / dev[k]
  const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', f, [1, 3, N, N]) }); const m = out[session.outputNames[0]].data
  let lo = Infinity; let hi = -Infinity; for (const v of m) { if (v < lo) lo = v; if (v > hi) hi = v }
  return Float32Array.from(m, (v) => (v - lo) / (hi - lo || 1))
}
async function byModel(c, onStage) {
  const first = await see(c, onStage); const b = boxOf(mainPieces(Uint8Array.from(first, (v) => (v > 0.5 ? 1 : 0)), N, N), N, N)
  if (!b || b.w * b.h < 0.02) throw new Error('The product could not be found in this photo. Mark it with your finger, choose another photo, or use Full photo.')
  // A second, closer look gives a cleaner edge.
  const pad = 0.05; const x = Math.max(0, b.x - pad); const y = Math.max(0, b.y - pad); const near = cropTo(c, { x, y, w: Math.min(1, b.x + b.w + pad) - x, h: Math.min(1, b.y + b.h + pad) - y })
  const m = await see(near, onStage); const main = mainPieces(Uint8Array.from(m, (v) => (v > 0.5 ? 1 : 0)), N, N); const zone = grow(main, N, N, 2)
  const mask = canvas(N, N); const mx = read(mask); const md = mx.createImageData(N, N); for (let p = 0; p < m.length; p += 1) md.data[p * 4 + 3] = zone[p] ? Math.max(0, Math.min(1, (m[p] - 0.3) / 0.55)) * 255 : 0; mx.putImageData(md, 0, 0)
  const o = canvas(near.width, near.height); const ox = read(o); ox.imageSmoothingQuality = 'high'; ox.drawImage(mask, 0, 0, o.width, o.height); ox.globalCompositeOperation = 'source-in'; ox.drawImage(near, 0, 0)
  // `at`: where it stood in the photo, so it can be put back in its place.
  const e = boxOf(main, N, N); const nw = Math.min(1, b.x + b.w + pad) - x; const nh = Math.min(1, b.y + b.h + pad) - y
  const t = cropTo(o, e); return { canvas: t, w: t.width, h: t.height, mode: 'cut', at: { x: x + e.x * nw, y: y + e.y * nh, w: e.w * nw, h: e.h * nh } }
}

// A photo on white, going onto black: the model gives the solid product, and
// the grey lines it misses (a glass handle) are kept as light lines.
async function forNight(c, onStage) {
  const t = fromWhite(c); if (!t) return byModel(c, onStage)
  const w = t.w; const h = t.h; const pad = canvas(w * 1.12, h * 1.12); const px = read(pad); px.fillStyle = '#fff'; px.fillRect(0, 0, pad.width, pad.height); const ox = Math.round(w * 0.06); const oy = Math.round(h * 0.06); px.drawImage(t.canvas, ox, oy)
  const m = await see(pad, onStage); const mask = canvas(N, N); const mx = read(mask); const md = mx.createImageData(N, N); const near = grow(Uint8Array.from(m, (v) => (v > 0.25 ? 1 : 0)), N, N, 4)
  for (let p = 0; p < m.length; p += 1) md.data[p * 4 + 3] = Math.max(0, Math.min(1, (m[p] - 0.5) / 0.4)) * 255; mx.putImageData(md, 0, 0)
  const big = canvas(w, h); const bx = read(big); bx.imageSmoothingQuality = 'high'; bx.drawImage(mask, -ox, -oy, pad.width, pad.height); const a = bx.getImageData(0, 0, w, h).data
  const x = read(t.canvas); const img = x.getImageData(0, 0, w, h); const q = img.data
  for (let p = 0; p < q.length; p += 4) {
    const solid = a[p + 3] / 255; const low = Math.min(q[p], q[p + 1], q[p + 2]); const y = Math.floor(p / 4 / w) / h
    const col = p / 4 % w; const cell = Math.floor((y * h + oy) / pad.height * N) * N + Math.floor((col + ox) / pad.width * N)
    const line = near[cell] ? 0 : Math.min(1, Math.max(0, (246 - low) / 90)) * Math.min(1, Math.max(0, (0.9 - y) / 0.12)); const al = Math.max(solid, line)
    const k = line > solid ? 1 : 0; for (let n = 0; n < 3; n += 1) q[p + n] += (225 - q[p + n]) * k; q[p + 3] = al * 255
  }
  x.putImageData(img, 0, 0); return { canvas: t.canvas, w, h, mode: 'cut' }
}

export async function liftProduct(photo, { crop, dark, onStage } = {}) {
  const c = cropTo(photo, crop); const white = (x) => { const h = Math.max(8, Math.round(200 * x.height / x.width)); return isOnWhite(small(x, 200, h), 200, h) }
  if (!dark && (white(photo) || white(c))) { const r = fromWhite(c); if (r) return r }
  if (dark && (white(photo) || white(c))) return forNight(c, onStage)
  return byModel(c, onStage)
}
export const wholePhoto = (photo, crop) => { const c = cropTo(photo, crop); return { canvas: c, w: c.width, h: c.height, mode: 'photo' } }
