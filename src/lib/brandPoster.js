import { MARK_CREAM, MARK_VIOLET, MARK_BOX, qrImage } from './posterKit.js'

// Posters for affiliates, in ZaMarket's own three colours only: ink, paper
// and the logo's violet. The picture ends at TOP; the strip under it (link,
// QR code, call to action) is drawn in the academy on each affiliate's phone.
export const W = 1080
export const TOP = 1144
export const H = 1350
export const INK = '#0E1013'
export const PAPER = '#FAF9F6'
export const VIOLET = '#7C5CFF'
export const STYLES = [['light', 'Light'], ['violet', 'Violet'], ['dark', 'Showroom'], ['photo', 'Full photo']]
const FAMILY = 'ZaMarket Poster'
export const posterFont = (weight, size) => `${weight} ${size}px "${FAMILY}", "Plus Jakarta Sans", "Segoe UI", sans-serif`
let fontJob
export function loadPosterFont() {
  fontJob ||= import('../assets/poster/plus-jakarta-sans.woff2?url').then(async (m) => {
    const f = new FontFace(FAMILY, `url(${m.default})`, { weight: '200 800' }); await f.load(); document.fonts.add(f)
  }).catch((e) => { fontJob = null; throw e })
  return fontJob
}

export function wrapWords(measure, text, width) {
  const out = []
  for (const part of String(text || '').split('\n')) {
    let line = ''
    for (const w of part.trim().split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${w}` : w
      if (line && measure(next) > width) { out.push(line); line = w } else line = next
    }
    if (line) out.push(line)
  }
  return out
}
// "Potato in. Chips out." reads best with one sentence on each line.
export const twoLines = (t) => { const s = String(t || '').trim(); return s.includes('\n') ? s : s.replace(/([.?!])\s+(?=\S)/, '$1\n') }
function fit(ctx, text, { weight = 800, max, min, width, lines, space = 0 }) {
  for (let size = max; ; size -= 4) {
    ctx.font = posterFont(weight, size); ctx.letterSpacing = `${size * space}px`; ctx.wordSpacing = `${size * 0.06}px`
    const m = (t) => ctx.measureText(t).width
    const L = wrapWords(m, text, width)
    if ((L.length <= lines && L.every((l) => m(l) <= width)) || size - 4 < min) return { size, L: L.slice(0, lines) }
  }
}
function write(ctx, f, x, y, lead, color, align = 'left') {
  ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'alphabetic'
  f.L.forEach((l, i) => ctx.fillText(l, x, y + f.size * 0.78 + i * f.size * lead))
  ctx.letterSpacing = '0px'; ctx.wordSpacing = '0px'
  return y + f.size * 0.78 + (f.L.length - 1) * f.size * lead + f.size * 0.24
}
function logo(ctx, ink, accent) {
  ctx.save(); ctx.translate(52, 50); const k = 100 / 728; ctx.scale(k, k); ctx.translate(-140, -330); ctx.translate(80, 314.286); ctx.scale(MARK_BOX.size / 679.545, MARK_BOX.size / 679.545)
  ctx.fillStyle = ink; ctx.fill(new Path2D(MARK_CREAM), 'evenodd'); ctx.fillStyle = accent; ctx.fill(new Path2D(MARK_VIOLET), 'evenodd'); ctx.restore()
  ctx.font = posterFont(800, 40); ctx.letterSpacing = '-0.8px'; ctx.fillStyle = ink; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillText('ZaMarket', 166, 88); ctx.letterSpacing = '0px'
}
function badge(ctx, x, y, s, d, bg, fg = '#fff') {
  ctx.save(); ctx.translate(x + s / 2, y + s / 2); ctx.rotate(-8 * Math.PI / 180)
  ctx.beginPath(); for (let i = 0; i < 40; i += 1) { const r = (i % 2 ? 0.455 : 0.5) * s; ctx.lineTo(r * Math.sin(i * Math.PI / 20), -r * Math.cos(i * Math.PI / 20)) } ctx.closePath(); ctx.fillStyle = bg; ctx.fill()
  const p = fit(ctx, d.price, { max: 100, min: 34, width: s * 0.8, lines: 1, space: -0.035 }); const small = s * 0.108
  ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'
  const mid = p.size * 0.35 + (d.was && !d.save ? small * 0.5 : 0); ctx.fillText(p.L[0] || '', 0, mid); ctx.letterSpacing = '0px'
  if (d.was) { ctx.font = posterFont(700, small); ctx.globalAlpha = 0.75; const wy = mid - p.size * 0.72 - small * 0.42; ctx.fillText(d.was, 0, wy); const w = ctx.measureText(d.was).width; ctx.fillRect(-w / 2 - 3, wy - small * 0.38, w + 6, 4); ctx.globalAlpha = 1 }
  if (d.save) { ctx.font = posterFont(800, small); ctx.fillText(d.save, 0, mid + small * 1.28) }
  ctx.restore()
}
// The product stands on the bottom of its box, with a soft shadow under it.
function stand(ctx, sub, box, dark) {
  const k = Math.min(box.w / sub.w, box.h / sub.h); const w = sub.w * k; const h = sub.h * k
  const x = box.x + (box.w - w) * (box.ax ?? 0.5); const y = box.y + box.h - h
  ctx.save(); ctx.translate(x + w / 2, y + h - 8); ctx.scale(1, 0.09); const g = ctx.createRadialGradient(0, 0, 0, 0, 0, w * 0.54)
  g.addColorStop(0, dark ? 'rgba(0,0,0,.85)' : 'rgba(14,16,19,.42)'); g.addColorStop(1, 'rgba(14,16,19,0)'); ctx.fillStyle = g; ctx.fillRect(-w, -w, w * 2, w * 2); ctx.restore()
  ctx.save(); if (sub.mode === 'multiply') ctx.globalCompositeOperation = 'multiply'; ctx.drawImage(sub.canvas, x, y, w, h); ctx.restore()
  return { x, y, w, h }
}

// On black, a dark product needs light behind it or it disappears: a plain
// grey studio light, no colour.
function lamp(ctx, box, from) {
  const x = box.x + box.w * 0.5; const y = box.y + box.h * 0.56; const r = Math.max(box.w, box.h) * 0.74
  ctx.save(); ctx.beginPath(); ctx.rect(0, from, W, TOP - from); ctx.clip(); ctx.globalCompositeOperation = 'lighten'; const g = ctx.createRadialGradient(x, y, 0, x, y, r)
  g.addColorStop(0, '#646A73'); g.addColorStop(0.45, '#363B43'); g.addColorStop(1, INK); ctx.fillStyle = g; ctx.fillRect(0, from, W, TOP); ctx.restore()
}

// d: { style, head, sub, price, was, save, facts }   sub: { canvas, w, h, mode } | photo canvas
export function drawPoster(ctx, d, subject) {
  ctx.save(); ctx.clearRect(0, 0, W, TOP); ctx.beginPath(); ctx.rect(0, 0, W, TOP); ctx.clip(); ctx.imageSmoothingQuality = 'high'
  const { style } = d; const head = twoLines(d.head); const ratio = subject ? subject.w / subject.h : 1; const HEAD = { space: -0.04 }
  if (style === 'photo') {
    ctx.fillStyle = INK; ctx.fillRect(0, 0, W, TOP)
    if (subject) { const k = Math.max(W / subject.w, TOP / subject.h); ctx.drawImage(subject.canvas, (W - subject.w * k) / 2, (TOP - subject.h * k) / 2, subject.w * k, subject.h * k) }
    const g = ctx.createLinearGradient(0, 0, 0, TOP * 0.62); g.addColorStop(0, 'rgba(14,16,19,.9)'); g.addColorStop(0.5, 'rgba(14,16,19,.72)'); g.addColorStop(1, 'rgba(14,16,19,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, TOP)
    logo(ctx, '#fff', VIOLET); const y = write(ctx, fit(ctx, head, { ...HEAD, max: 168, min: 72, width: 970, lines: 2 }), 52, 150, 0.98, '#fff')
    if (d.sub) write(ctx, fit(ctx, d.sub, { weight: 700, max: 43, min: 30, width: 900, lines: 2, space: -0.02 }), 56, y + 14, 1.3, '#fff')
    if (d.price) badge(ctx, 734, 814, 306, d, VIOLET)
  } else if (style === 'dark') {
    ctx.fillStyle = INK; ctx.fillRect(0, 0, W, TOP); ctx.fillStyle = '#1B1F25'; ctx.fillRect(0, 797, W, TOP)
    logo(ctx, '#fff', VIOLET); const y = write(ctx, fit(ctx, head, { ...HEAD, max: 156, min: 72, width: 976, lines: 2 }), 52, 150, 0.98, '#fff')
    if (subject) stand(ctx, subject, { x: 50, y: y + 6, w: 980, h: 1000 - y }, true)
    const facts = fit(ctx, d.facts || d.sub || '', { weight: 700, max: 32, min: 22, width: 450, lines: 2, space: -0.02 }); write(ctx, facts, 1028, 1040, 1.35, '#fff', 'right')
    if (d.price) write(ctx, fit(ctx, d.price, { max: 104, min: 60, width: 540, lines: 1, space: -0.05 }), 52, 1032, 1, '#fff')
  } else {
    const violet = style === 'violet'; const wide = ratio >= 1.2; const tall = !violet && ratio < 0.7
    const page = d.night ? INK : PAPER; const words = d.night ? '#fff' : INK
    ctx.fillStyle = page; ctx.fillRect(0, 0, W, TOP); if (violet) { ctx.fillStyle = VIOLET; ctx.fillRect(0, 0, W, 560) }
    const ink = violet ? '#fff' : words; const put = (box) => { if (d.night) lamp(ctx, box, violet ? 560 : 0); return stand(ctx, subject, box, d.night) }; logo(ctx, ink, violet ? INK : VIOLET)
    if (tall) {
      const y = write(ctx, fit(ctx, head, { ...HEAD, max: 140, min: 64, width: 500, lines: 3 }), 52, 150, 0.98, words)
      write(ctx, fit(ctx, d.sub, { weight: 700, max: 41, min: 28, width: 480, lines: 4, space: -0.02 }), 56, y + 34, 1.45, words)
      if (subject) put({ x: 556, y: 84, w: 506, h: 1024 })
      if (d.price) badge(ctx, 76, 798, 330, d, VIOLET)
    } else if (wide) {
      const y = write(ctx, fit(ctx, head, { ...HEAD, max: 184, min: 76, width: 976, lines: 2 }), 52, 142, 0.98, ink)
      const s = fit(ctx, d.sub, { weight: 700, max: 43, min: 30, width: 970, lines: violet ? 2 : 1, space: -0.025 }); const e = write(ctx, s, 56, violet ? 596 : y + 14, 1.3, words)
      const at = subject ? put({ x: 14, y: e + 24, w: 1052, h: 1092 - e }) : { y: 600 }
      if (d.price) badge(ctx, 752, Math.min(Math.max(e - 6, at.y - 60), 780), 300, d, VIOLET)
    } else {
      const y = write(ctx, fit(ctx, head, { ...HEAD, max: 184, min: 76, width: 976, lines: 2 }), 52, 150, 0.98, ink); const from = violet ? 600 : Math.max(y + 40, 540)
      write(ctx, fit(ctx, d.sub, { weight: 700, max: 44, min: 30, width: 480, lines: 3, space: -0.02 }), 56, from, 1.3, words)
      if (subject) put({ x: 560, y: violet ? 584 : y + 20, w: 486, h: violet ? 520 : 1096 - y, ax: 0.8 })
      if (d.price) badge(ctx, 92, 808, 300, d, violet && !d.night ? INK : VIOLET)
    }
  }
  ctx.restore()
}

// The strip under the picture. Without a link it is the preview of an
// affiliate's copy (theirs is drawn in the academy, zakit.js); with a link and
// its code it is ZaMarket's own copy, to post on our pages.
export function drawStrip(ctx, { cta, light, night, link, qr }) {
  ctx.save(); ctx.fillStyle = light ? PAPER : INK; ctx.fillRect(0, TOP, W, H - TOP); if (night) { ctx.fillStyle = '#2B3038'; ctx.fillRect(50, TOP, W - 100, 2) }
  ctx.font = posterFont(800, 38); ctx.letterSpacing = '-0.8px'; const w = Math.min(780, ctx.measureText(cta).width + 68); ctx.fillStyle = VIOLET; ctx.beginPath(); ctx.roundRect(50, TOP + 40, w, 78, 39); ctx.fill()
  ctx.fillStyle = '#fff'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(cta, 84, TOP + 80); ctx.letterSpacing = '0px'
  ctx.fillStyle = light ? INK : '#fff'; let ls = 26; if (link) { ls = 31; do { ls -= 1; ctx.font = posterFont(700, ls) } while (ls > 16 && ctx.measureText(link).width > 800) } else ctx.font = posterFont(700, ls)
  ctx.fillText(link || 'Each affiliate’s own link goes here', 52, TOP + 154)
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.roundRect(890, TOP + 24, 158, 158, 16); ctx.fill()
  if (qr) { ctx.imageSmoothingEnabled = false; ctx.drawImage(qr, 898, TOP + 32, 142, 142); ctx.restore(); return }
  ctx.strokeStyle = '#C9C4BA'; ctx.lineWidth = 3; ctx.setLineDash([9, 8]); ctx.strokeRect(906, TOP + 40, 126, 126); ctx.setLineDash([])
  ctx.fillStyle = INK; ctx.font = posterFont(800, 25); ctx.textAlign = 'center'; ctx.fillText('Their', 969, TOP + 88); ctx.fillText('QR code', 969, TOP + 118); ctx.restore()
}

// Our own finished copy of a poster: `top` is the picture (a canvas or image).
export async function ownPoster(top, { cta, link, light, night }) {
  await loadPosterFont(); const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.drawImage(top, 0, 0, W, TOP)
  const qr = await qrImage(link, INK, '#ffffff'); if (!qr) throw new Error('The QR code could not be made. Try again.')
  drawStrip(x, { cta, light, night, link: link.replace(/^https?:\/\//, ''), qr })
  return new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be made. Try again.'))), 'image/jpeg', 0.94))
}
export const ownLink = (slug, car) => `https://zamarket.shop/${car ? 'car' : 'p'}/${encodeURIComponent(slug)}`
// Opens the phone's share sheet where there is one; saves the file otherwise.
export async function handOver(blob, title) {
  const name = `${String(title).replace(/[^\p{L}\d ._-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'ZaMarket poster'}.jpg`; const file = new File([blob], name, { type: 'image/jpeg' })
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file] }); return 'shared' } catch (e) { if (e?.name === 'AbortError') return 'stopped' } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); return 'saved'
}

// Headlines to start from. Written by hand; they promise nothing the listing
// does not say. The number of seats comes from the listing itself.
const IDEAS = [
  [/mattress|air ?bed/i, ['Visitors coming?', 'Visitors tonight?']], [/chips? cutter|chopper/i, ['Potato in. Chips out.', 'Chips, cut in one push.']],
  [/blender|grinder/i, ['Big jar. Big motor.', 'Blend it. Pour it.']], [/kettle/i, ['Tea in a few minutes.', 'Who wants tea?']], [/fryer/i, ['Start frying.', 'Two pans. More chips.']],
  [/stove|burner|cooker/i, ['Two pots. One stove.', 'Dinner, sorted.']], [/cupcake/i, ['Order 12. Share 10.', 'One box. Twelve smiles.']], [/pizza/i, ['Pizza tonight?', 'Don’t cook. Order pizza.']],
  [/don(ut|ughnut)s?/i, ['One is never enough.', 'Tea needs donuts.']], [/samoo?sa|half moon/i, ['Tea time, sorted.', 'Visitors? Samoosas.']], [/cake|loaf/i, ['Got something to celebrate?', 'Save me a slice.']],
  [/tracksuit|fleece/i, ['Comfort, all day.']], [/jacket/i, ['Dress it up.']], [/shirt|shorts/i, ['Take it easy.']],
]
export function headIdeas(name, vehicle) {
  if (vehicle) { const s = Number(String(vehicle.seats || '').replace(/\D/g, '')); return [s === 7 ? 'Seven seats. Room for all.' : null, 'Your next car?', [vehicle.make, vehicle.model].filter(Boolean).join(' ')].filter(Boolean) }
  const hit = IDEAS.find(([re]) => re.test(name || '')); return hit ? hit[1] : []
}
// "Save K430" only when the listing really has an old, higher price.
export function priceWords(p, money) {
  const price = Number(p?.price) || 0; const was = Number(p?.normal_price) || 0
  return { price: price ? money(price, { whole: true }) : '', was: was > price && price ? money(was, { whole: true }) : '', save: was > price && price ? `Save ${money(was - price, { whole: true })}` : '' }
}
