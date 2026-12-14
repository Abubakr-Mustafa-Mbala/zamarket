import { aheadShort } from './madeToOrder.js'
import { FORMATS, directionFrom, load, rounded, cover, coverRounded, fit, wrap, tracked, trackedWidth, enhance, grain, vignette, scrim, divider, qrImage, qrMinSize, qrPanel, brandLockup } from './posterKit'
import { money } from './format'
import { vehicleOf, factLine, standoutFeatures, priceNote, vehicleTitle, km } from './vehicle'

// ---------------------------------------------------------------------------
// Product posters.
//
// A shop post and a product post are arguing different things. A shop post
// asks "what is this business, and why would I look?" A product post argues
// one thing only: this item, this price, from this seller, tap here. So the
// product is the hero and the shop is the signature — the exact inverse of
// the store poster, which is why they are two files and not one switch.
//
// Everything on the poster is read off the product row and the shop row. The
// name, the price, the photographs, the seller's own benefit lines, how it is
// fulfilled. There is no code path in this file that can produce:
//
//   · a review, a star rating or a testimonial that was not left
//   · "only 2 left", "selling fast", "limited" or any other scarcity
//   · a discount, a "was" price or a saving that is not in normal_price
//   · a guarantee, a warranty, a delivery promise or a date
//   · a photograph of anything other than this product
//
// That is not caution, it is the whole value of the thing. A seller posts
// these to their own status, under their own name, to people who know them.
// One invented claim and it is their reputation that pays, not ours.
//
// A real saving is different from an invented one: if the seller entered a
// normal_price above the price, that is a fact in the data and the poster may
// show it, struck through, without hype.
// ---------------------------------------------------------------------------

export const PRODUCT_FORMATS = FORMATS

// The two designs ZaMarket offers. Both are photograph-led, because a poster
// without a real product photograph does not sell anything. The other
// layouts in this file are kept only as fallbacks below -- they are never
// offered as a choice.
export const PRODUCT_DESIGNS = {
  hero: {
    key: 'hero', label: 'Full-bleed hero',
    note: 'A real photograph fills the poster. Best for one strong product photograph.',
  },
  gallery: {
    key: 'gallery', label: 'Several angles',
    note: 'One main product photo and smaller supporting photos, only when at least two exist.',
  },
  catalogue: {
    key: 'catalogue', label: 'Clean Catalogue',
    note: 'The photo fills the poster, with the name on top and the price at the bottom.',
  },
  split: {
    key: 'split', label: 'Editorial Split',
    note: 'The photo fills the poster, with the name, selling points and price on a shadow beside it.',
  },
}

// Drawn only when a product has no usable photograph, so the poster is not an
// empty frame. Not offered in any picker.
export const FALLBACK_DESIGN = 'editorial'

// --- what the poster is allowed to say -----------------------------------

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0)

// A saving only exists if the seller entered one. No percentages are invented
// and nothing is rounded in our favour.
export function savingOf(product) {
  const was = n(product?.normal_price)
  const now = n(product?.price)
  if (!was || !now || was <= now) return null
  return { was, now, off: was - now }
}

// How this item actually reaches the customer, in the seller's terms. Every
// branch here is a fact from the row; none of them promise a date.
export function fulfilmentOf(product) {
  const days = n(product?.lead_time_days)
  if (product?.offering_type === 'vehicle') return 'View vehicle · enquire for details'
  if (product?.offering_type === 'lunch') return `Order by ${n(product?.cutoff_hour) || 18}:00 the day before`
  if (product?.fulfilment === 'service') return 'A service · booked online, confirmed by phone'
  if (['salam', 'wakala', 'request'].includes(product?.fulfilment)) return aheadShort(product)
  if (product?.fulfilment === 'made_to_order') {
    return days > 0 ? `Made to order · about ${days} day${days === 1 ? '' : 's'} to prepare` : 'Made to order'
  }
  return 'In stock'
}

// Tidy up a line a seller typed. Sellers paste from everywhere, so a line
// arrives with a leading bullet, a dash, stray dots or doubled spaces, and
// those were going straight onto the poster and into the caption — which is
// where "·· mess free counters — — —" came from.
function tidy(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    // leading bullets, dashes, dots, arrows, stars
    .replace(/^[\s•·‣▪◦*\-–—>»→.]+/, '')
    // trailing dashes and dots, including an ellipsis the seller typed
    .replace(/[\s\-–—·•.]+$/, '')
    .trim()
}

// The seller's own words about why it is worth having. Their benefit lines
// first — they wrote those — then their description, split into whole
// sentences. Nothing is generated: if they wrote nothing, nothing is said.
//
// `limit` is for the POSTER, where a line has to physically fit. A line that
// is too long is SKIPPED rather than cut, because half a sentence ending in
// "…" tells the reader nothing and looks broken. Only if nothing at all fits
// is a line shortened, and then at a word boundary.
//
// The caption passes no limit and gets the lines whole — a caption has all
// the room in the world, and that is what people actually read.
export function sellingPoints(product, want = 4, limit = 0) {
  const seen = new Set()
  const out = []
  const add = (raw) => {
    const t = tidy(raw)
    if (t.length < 6) return
    const key = t.toLowerCase()
    if (seen.has(key)) return
    if (limit && t.length > limit) return
    seen.add(key)
    out.push(t)
  }

  // A vehicle's selling points are its facts: year, mileage, gearbox, fuel.
  // A vehicle's selling points: the four facts every buyer asks first, then its
  // standout features (only ones saved on the listing), then where it is.
  if (product?.offering_type === 'vehicle') {
    const v = vehicleOf(product)
    add(factLine(v, 4))
    for (const f of standoutFeatures(v, 3)) add(f)
    if (v.location) add(`In ${v.location}`)
    return out.slice(0, want)
  }

  for (const b of (product?.benefits || [])) {
    add(b)
    if (out.length === want) return out
  }

  // Whole sentences: split on terminators but keep them out of the result,
  // and never break on a decimal point or an abbreviation.
  const desc = tidy(product?.description).replace(/\s*\n\s*/g, '. ')
  for (const part of desc.split(/(?<![0-9])[.;!?]+(?=\s|$)/)) {
    add(part)
    if (out.length === want) break
  }

  // Everything was too long for the poster. Rather than show nothing, take
  // the shortest one and cut it at a word, not mid-word.
  if (!out.length && limit) {
    const all = [...(product?.benefits || []), ...tidy(product?.description).split(/(?<![0-9])[.;!?]+(?=\s|$)/)]
      .map(tidy).filter((t) => t.length >= 6).sort((a, b) => a.length - b.length)
    if (all.length) {
      const t = all[0]
      out.push(t.length <= limit ? t : `${t.slice(0, t.lastIndexOf(' ', limit) > 20 ? t.lastIndexOf(' ', limit) : limit).trimEnd()}…`)
    }
  }
  return out
}

// Pictures of THIS product, in the order the seller arranged them. No stock
// photography, no picture borrowed from another listing.
export function shotsOf(product, want = 4) {
  const seen = new Set()
  const out = []
  for (const src of (product?.images || [])) {
    if (!src || seen.has(src)) continue
    seen.add(src); out.push(src)
    if (out.length === want) break
  }
  return out
}

// The art direction comes from the product first and the shop second, so a
// cake from a general store still gets the food treatment.
export function directionForProduct(product, store) {
  return directionFrom(
    product?.category, product?.name, product?.description,
    store?.category, store?.business_name,
  )
}

// Which design suits what the seller actually has. Offered as a star in the
// studio, never forced: the seller always picks.
export function recommendedDesign(product, store) {
  const shots = shotsOf(product, 4)
  // Two photographs or more and the supporting shots earn their place;
  // otherwise one photograph filling the poster is the stronger advert.
  if (shots.length >= 2) return 'gallery'
  if (shots.length) return 'hero'
  return FALLBACK_DESIGN
}

// --- the poster ----------------------------------------------------------

export async function renderProductPoster({
  product, store = null, settings = {}, link,
  design = 'hero', format = 'portrait', selectedPhoto = null,
}) {
  const fmt = PRODUCT_FORMATS[format] || PRODUCT_FORMATS.portrait
  const dir = directionForProduct(product, store)
  const { w, h } = fmt
  const wide = w > h
  dir._s = w / 1080
  // Vehicle prices read as whole kwacha: K285,000, not K285,000.00.
  dir._whole = product?.offering_type === 'vehicle'

  const canvas = document.createElement('canvas')
  canvas.width = w; canvas.height = h
  const ctx = canvas.getContext('2d')
  if (document.fonts?.ready) { try { await document.fonts.ready } catch { /* fonts are optional */ } }

  const name = String(product?.name || 'This item').trim()
  const price = n(product?.price)
  const saving = savingOf(product)
  // 64 characters is what fits a poster line at this size. Anything longer
  // is skipped rather than cut; the caption carries the full text.
  const points = sellingPoints(product, wide ? 3 : 4, 64)
  // An affiliate can choose any uploaded image as the lead, without
  // changing the seller's gallery order or losing other angles.
  const allPicks = shotsOf(product, 40)
  const lead = allPicks.includes(selectedPhoto) ? selectedPhoto : allPicks[0]
  const picks = [lead, ...allPicks.filter((photo) => photo !== lead)].filter(Boolean).slice(0, wide ? 3 : 4)
  const shopName = store?.business_name || ''
  const place = String(store?.town || store?.location || '').split(',')[0].trim()

  // Delivery is only ever stated from the marketplace setting, never guessed.
  const deliveryLine = product?.offering_type !== 'vehicle' && String(settings?.delivery_included) === 'true'
    ? 'Delivery included'
    : ''

  const [logo, ...loaded] = await Promise.all([
    load(store?.logo_url),
    ...picks.map((s) => load(s)),
  ])
  const shots = loaded.filter(Boolean)
  const hero = shots[0] || null
  const qr = await qrImage(link, dir.ground, '#FFFFFF')

  const pad = Math.round(w * (wide ? 0.045 : 0.065))
  ctx.fillStyle = dir.ground
  ctx.fillRect(0, 0, w, h)

  const api = {
    ctx, w, h, pad, dir, wide, name, price, saving, points, shots, hero,
    logo, qr, link, shopName, place, deliveryLine,
    fulfilment: fulfilmentOf(product),
    category: String(product?.category || '').trim(),
    car: carInfo(product, wide),
  }

  // A design that needs something the seller does not have falls back rather
  // than drawing an empty frame.
  let chosen = design
  if ((chosen === 'gallery' && shots.length < 2) || (chosen === 'detail' && !points.length)) {
    chosen = hero ? 'hero' : FALLBACK_DESIGN
  }
  // Every offered design is photograph-led, so without a photograph there is
  // nothing to lead with and the fallback layout draws instead.
  if (!hero) chosen = FALLBACK_DESIGN

  const draw = {
    hero: drawHero,
    editorial: drawEditorial,
    detail: drawDetail,
    gallery: drawGallery,
    catalogue: drawCatalogue,
    split: drawSplit,
    statement: drawStatement,
  }[chosen] || drawHero

  draw(api)

  grain(ctx, w, h)
  enhance(canvas)

  return await new Promise((res) => canvas.toBlob((b) => res(b), 'image/jpeg', 0.93))
}

// --- shared pieces --------------------------------------------------------

// Everything below positions from the TOP of a block, never from a text
// baseline. Mixing the two is what makes canvas layouts collide: fillText
// takes a baseline, so a 60px heading drawn "at y" actually occupies the 60
// pixels above y, straight through whatever was drawn there first. Each
// helper here takes a top edge and returns the height it used, so a layout
// is just a running total.

const TOP = 0.80   // baseline sits this far down a line box

// How tall the price block will be, before anything is drawn. Needed because
// the hero layout stacks upwards from the bottom and has to know first.
function priceHeight(ctx, dir, saving, price, maxW) {
  const now = money(price, dir._whole ? { whole: true } : undefined)
  const size = fit(ctx, now, maxW * (saving ? 0.66 : 1), Math.round(dir._s * 104), Math.round(dir._s * 44), 800, dir.body)
  return { size, h: Math.round(size * 1.02) }
}

// The price, with a real "was" beside it when there is one. This is the single
// most important thing on the poster, drawn to be read across a room.
//
// `x` is the left edge, the centre, or the right edge depending on `align`,
// and the whole group — price plus struck-through was-price — is aligned as
// one unit, so a centred price with a saving stays centred.
function priceBlock(ctx, dir, x, topY, saving, price, maxW, align = 'left') {
  const now = money(price, dir._whole ? { whole: true } : undefined)
  const { size, h } = priceHeight(ctx, dir, saving, price, maxW)
  const base = topY + size * TOP

  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = `800 ${size}px ${dir.body}`
  const nowW = ctx.measureText(now).width

  const wasSize = Math.round(size * 0.40)
  const gapW = Math.round(dir._s * 20)
  let wasW = 0
  if (saving) {
    ctx.font = `400 ${wasSize}px ${dir.body}`
    wasW = ctx.measureText(money(saving.was)).width
  }
  const groupW = nowW + (saving ? gapW + wasW : 0)
  const left = align === 'center' ? x - groupW / 2 : align === 'right' ? x - groupW : x

  // Right-aligned, the old price reads better before the new one — otherwise
  // the small struck-through figure ends up jammed against the margin and the
  // price people are meant to read is not the one at the edge.
  const wasFirst = align === 'right'
  const nowX = wasFirst && saving ? left + wasW + gapW : left

  ctx.font = `800 ${size}px ${dir.body}`
  ctx.fillStyle = dir.accent
  ctx.fillText(now, nowX, base)

  if (saving) {
    const wx = wasFirst ? left : left + nowW + gapW
    const wy = base - size * 0.08
    ctx.font = `400 ${wasSize}px ${dir.body}`
    ctx.fillStyle = dir.ink2
    ctx.fillText(money(saving.was), wx, wy)
    ctx.strokeStyle = dir.ink2
    ctx.globalAlpha = 0.85
    ctx.lineWidth = Math.max(1.6, dir._s * 2.2)
    ctx.beginPath()
    ctx.moveTo(wx, wy - wasSize * 0.3)
    ctx.lineTo(wx + wasW, wy - wasSize * 0.3)
    ctx.stroke()
  }
  ctx.restore()
  return h
}

// The small uppercase line above a name. Takes a top edge like everything else.
function eyebrow(ctx, dir, x, topY, text, align = 'left', colour = null) {
  if (!text) return 0
  const size = Math.round(dir._s * 16)
  const t = String(text).toUpperCase()
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = `700 ${size}px ${dir.body}`
  const tw = trackedWidth(ctx, t, 2.8)
  const left = align === 'center' ? x - tw / 2 : align === 'right' ? x - tw : x
  ctx.fillStyle = colour || dir.accent
  tracked(ctx, t, left, topY + size * TOP, 2.8)
  ctx.restore()
  return Math.round(size * 1.45)
}

// The product name. Returns the height it used so the next block can follow.
function nameBlock(ctx, dir, x, topY, maxW, text, size, maxLines = 2, align = 'left', colour = null, weight = 700) {
  ctx.save()
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
  ctx.font = `${weight} ${size}px ${dir.display}`
  const lines = wrap(ctx, text, maxW, maxLines)
  ctx.fillStyle = colour || dir.ink
  const lh = size * 1.12
  lines.forEach((line, i) => {
    const lw = ctx.measureText(line).width
    const left = align === 'center' ? x - lw / 2 : align === 'right' ? x - lw : x
    ctx.fillText(line, left, topY + size * TOP + i * lh)
  })
  ctx.restore()
  return Math.round(lines.length * lh)
}

// The seller's signature. The product is still the hero, but a mark small
// enough to miss does the seller no good: a buyer should be able to tell at a
// glance whose shop this is, so the mark is set at a size that reads on a
// phone screen rather than a decorative dot.
function sellerLine(ctx, dir, x, y, logo, shopName, place, maxW) {
  if (!shopName) return 0
  const r = Math.round(dir._s * 42)
  let cx = x
  ctx.save()
  ctx.textBaseline = 'middle'
  if (logo) {
    ctx.save()
    ctx.beginPath(); ctx.arc(cx + r, y, r, 0, Math.PI * 2); ctx.clip()
    const s = Math.max((r * 2) / logo.width, (r * 2) / logo.height)
    ctx.drawImage(logo, cx + r - (logo.width * s) / 2, y - (logo.height * s) / 2, logo.width * s, logo.height * s)
    ctx.restore()
    ctx.strokeStyle = dir.accent; ctx.globalAlpha = 0.5; ctx.lineWidth = 1.2
    ctx.beginPath(); ctx.arc(cx + r, y, r, 0, Math.PI * 2); ctx.stroke()
    ctx.globalAlpha = 1
    cx += r * 2 + Math.round(dir._s * 14)
  }
  const label = place ? `${shopName} · ${place}` : shopName
  const size = fit(ctx, label, maxW - (cx - x), Math.round(dir._s * 26), Math.round(dir._s * 15), 600, dir.body)
  ctx.font = `600 ${size}px ${dir.body}`
  ctx.fillStyle = dir.ink
  ctx.fillText(label, cx, y)
  ctx.restore()
  return r * 2
}

// Facts, as small pills. Each one is a statement the data supports.
function factRow(ctx, dir, x, y, maxW, facts) {
  const h = Math.round(dir._s * 38)
  let cx = x
  ctx.save()
  ctx.textBaseline = 'middle'
  for (const f of facts) {
    if (!f) continue
    ctx.font = `600 ${Math.round(dir._s * 17)}px ${dir.body}`
    const tw = ctx.measureText(f).width
    const bw = tw + Math.round(dir._s * 32)
    if (cx + bw > x + maxW) break
    ctx.fillStyle = dir.accentSoft
    rounded(ctx, cx, y, bw, h, h / 2); ctx.fill()
    ctx.fillStyle = dir.ink
    ctx.fillText(f, cx + Math.round(dir._s * 16), y + h / 2 + 1)
    cx += bw + Math.round(dir._s * 10)
  }
  ctx.restore()
  return h
}

// The seller's own lines, ticked. The tick is ornament; the words are theirs.
function pointList(ctx, dir, x, y, maxW, points, gap) {
  let cy = y
  ctx.save()
  ctx.textBaseline = 'middle'
  for (const p of points) {
    const size = Math.round(dir._s * 25)
    ctx.font = `500 ${size}px ${dir.body}`
    const lines = wrap(ctx, p, maxW - Math.round(dir._s * 42), 2)
    ctx.strokeStyle = dir.accent
    ctx.lineWidth = Math.max(1.8, dir._s * 2.6)
    ctx.lineCap = 'round'
    const ty = cy + size * 0.52
    ctx.beginPath()
    ctx.moveTo(x + dir._s * 3, ty)
    ctx.lineTo(x + dir._s * 11, ty + dir._s * 8)
    ctx.lineTo(x + dir._s * 25, ty - dir._s * 10)
    ctx.stroke()
    ctx.fillStyle = dir.ink2
    lines.forEach((line, i) => ctx.fillText(line, x + Math.round(dir._s * 42), cy + size * 0.55 + i * size * 1.32))
    cy += lines.length * size * 1.32 + gap
  }
  ctx.restore()
  return cy - y
}

// Where it comes from and how to get it. The QR is a real code of the real
// product link — point a phone at the poster and that page opens.
function buyFooter(ctx, dir, x, y, width, height, qr, link) {
  ctx.save()
  const g = ctx.createLinearGradient(x, y, x + width, y + height)
  g.addColorStop(0, '#2A2060'); g.addColorStop(1, '#4B3AA8')
  ctx.fillStyle = g
  ctx.fillRect(x, y, width, height)

  const cy = y + height / 2
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left'
  const lx = x + Math.round(width * 0.05)
  // The real mark, not the name typed out. brandLockup draws from a
  // baseline, so the y here is the top of the symbol.
  const mark = Math.round(dir._s * 32)
  ctx.textBaseline = 'alphabetic'
  brandLockup(ctx, lx, cy - mark * 1.15, mark)
  ctx.textBaseline = 'middle'

  ctx.fillStyle = 'rgba(255,255,255,0.80)'
  ctx.font = `500 ${Math.round(dir._s * 18)}px ${dir.body}`
  ctx.fillText('View details and next steps at zamarket.shop', lx, cy + mark * 0.62)

  if (qr) {
    // Never smaller than the size a phone can actually read. On a short
    // format that means the card stands proud of the band, which reads as
    // deliberate and keeps the code usable.
    const q = Math.max(Math.round(height * 0.66), qrMinSize(width))
    const qx = x + width - q - Math.round(width * 0.05)
    // Centred on the band where it fits, but never past the edge of the
    // poster: a code with its bottom row cropped off does not scan, and the
    // crop is only a few pixels, so it looks perfectly fine while being
    // useless. On a short format the card simply rides up over the band.
    const bleed = Math.round(q * 0.07) + 4
    const qy = Math.min(cy - q / 2, y + height - q - bleed)
    qrPanel(ctx, qr, qx, qy, q)
    ctx.fillStyle = 'rgba(255,255,255,0.82)'
    ctx.font = `600 ${Math.round(dir._s * 15)}px ${dir.body}`
    ctx.textAlign = 'right'
    ctx.fillText('Scan for details', qx - Math.round(dir._s * 22), cy)
  } else if (link) {
    ctx.textAlign = 'right'
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.font = `600 ${Math.round(dir._s * 18)}px ${dir.body}`
    ctx.fillText(String(link).replace(/^https?:\/\//, ''), x + width - Math.round(width * 0.05), cy)
  }
  ctx.restore()
}

// A product with no photograph still has to look deliberate rather than
// broken: its own initial, set large on the brand colour.
function placeholder(ctx, dir, x, y, w, h, label) {
  ctx.save()
  rounded(ctx, x, y, w, h, Math.round(dir._s * 20)); ctx.clip()
  const g = ctx.createLinearGradient(x, y, x + w, y + h)
  g.addColorStop(0, dir.accentSoft); g.addColorStop(1, dir.panel)
  ctx.fillStyle = g
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = dir.accent
  ctx.globalAlpha = 0.5
  const letter = String(label || '?').trim().charAt(0).toUpperCase() || '?'
  ctx.font = `800 ${Math.round(Math.min(w, h) * 0.46)}px ${dir.display}`
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
  ctx.fillText(letter, x + w / 2, y + h / 2)
  ctx.restore()
}

// --- layouts --------------------------------------------------------------
// 1. Full-bleed hero. The photograph is the poster, the words sit over it.
//
// This one stacks UPWARDS from the bottom edge, because the price must not be
// pushed off by a long name. Every block is measured before it is placed.
function drawHero({ ctx, w, h, pad, dir, name, price, saving, hero, logo, qr,
  link, shopName, place, fulfilment, deliveryLine, category, wide }) {
  const footerH = Math.round(h * (wide ? 0.19 : 0.13))
  const imgH = h - footerH
  const maxW = w - pad * 2

  if (hero) cover(ctx, hero, 0, 0, w, imgH, 0.38)
  else placeholder(ctx, dir, 0, 0, w, imgH, name)

  vignette(ctx, w, imgH, dir.vignette)
  scrim(ctx, 0, imgH * 0.30, w, imgH * 0.70, 'rgba(0,0,0,0)', 'rgba(0,0,0,0.90)')

  // Category first, top-left, so there is context before the eye finds the price.
  if (category) {
    ctx.save()
    ctx.font = `700 ${Math.round(dir._s * 17)}px ${dir.body}`
    const t = category.toUpperCase()
    const tw = trackedWidth(ctx, t, 2.6)
    const bh = Math.round(dir._s * 42)
    ctx.fillStyle = 'rgba(0,0,0,0.45)'
    rounded(ctx, pad, pad, tw + Math.round(dir._s * 36), bh, bh / 2); ctx.fill()
    ctx.fillStyle = '#FFFFFF'
    ctx.textBaseline = 'middle'
    tracked(ctx, t, pad + Math.round(dir._s * 18), pad + bh / 2 + 1, 2.6)
    ctx.restore()
  }

  // Everything over the photograph is white, whatever the direction's ink is.
  const over = { ...dir, ink: '#FFFFFF', ink2: 'rgba(255,255,255,0.78)', accent: '#FFFFFF' }
  let bottom = imgH - pad

  const facts = [fulfilment, deliveryLine].filter(Boolean)
  if (facts.length) {
    const fh = Math.round(dir._s * 38)
    bottom -= fh
    ctx.save()
    ctx.textBaseline = 'middle'
    let cx = pad
    for (const f of facts) {
      ctx.font = `600 ${Math.round(dir._s * 17)}px ${dir.body}`
      const bw = ctx.measureText(f).width + Math.round(dir._s * 32)
      if (cx + bw > w - pad) break
      ctx.fillStyle = 'rgba(255,255,255,0.18)'
      rounded(ctx, cx, bottom, bw, fh, fh / 2); ctx.fill()
      ctx.fillStyle = '#FFFFFF'
      ctx.fillText(f, cx + Math.round(dir._s * 16), bottom + fh / 2 + 1)
      cx += bw + Math.round(dir._s * 10)
    }
    ctx.restore()
    bottom -= Math.round(dir._s * 24)
  }

  const { h: priceH } = priceHeight(ctx, dir, saving, price, maxW)
  bottom -= priceH
  priceBlock(ctx, over, pad, bottom, saving, price, maxW)
  bottom -= Math.round(dir._s * 16)

  const nSize = Math.round(dir._s * (wide ? 46 : 58))
  ctx.font = `700 ${nSize}px ${dir.display}`
  const nLines = wrap(ctx, name, maxW, 2).length
  const nameH = Math.round(nLines * nSize * 1.12)
  bottom -= nameH
  nameBlock(ctx, over, pad, bottom, maxW, name, nSize, 2, 'left', '#FFFFFF')
  bottom -= Math.round(dir._s * 24)

  if (shopName) {
    const sh = Math.round(dir._s * 42)
    bottom -= sh
    sellerLine(ctx, over, pad, bottom + sh / 2, logo, shopName, place, maxW)
  }

  buyFooter(ctx, dir, 0, imgH, w, footerH, qr, link)
}

// Light editorial layouts are deliberate alternatives to the full-bleed dark
// hero. Content panels use a high-contrast ivory/soft-lilac palette instead of
// an oversized empty brown/black rectangle beneath the product photo. The
// seller's actual photos and words remain the source of all product claims.
function editorialPalette(dir) {
  const food = dir.key === 'food'
  const beauty = dir.key === 'beauty'
  return {
    ...dir,
    ground: food ? '#FBF5EB' : beauty ? '#FFF5FA' : '#F8F6FC',
    panel: '#FFFFFF',
    ink: '#241B30',
    ink2: '#635D6C',
    accent: food ? '#94502B' : beauty ? '#954673' : '#6440B4',
    accentSoft: food ? '#F6E7D3' : beauty ? '#F7E3EF' : '#ECE5FA',
  }
}

// 2. Editorial. Photograph above, typeset block below. The one design that
//    still works with no photograph at all, so it is the fallback.
function drawEditorial({ ctx, w, h, pad, dir, name, price, saving, points, hero,
  logo, qr, link, shopName, place, fulfilment, deliveryLine, category, wide }) {
  const footerH = Math.round(h * (wide ? 0.2 : 0.125))
  const body = h - footerH
  const maxW = w - pad * 2
  const imgH = Math.round((body - pad) * (wide ? 0.5 : 0.46))
  const footerDirection = dir
  dir = editorialPalette(dir)
  ctx.fillStyle = dir.ground
  ctx.fillRect(0, 0, w, body)

  if (hero) coverRounded(ctx, hero, pad, pad, maxW, imgH, Math.round(dir._s * 20), 0.42)
  else placeholder(ctx, dir, pad, pad, maxW, imgH, name)

  let y = pad + imgH + Math.round(dir._s * 40)
  y += eyebrow(ctx, dir, pad, y, category)
  y += Math.round(dir._s * 6)

  const nSize = Math.round(dir._s * (wide ? 40 : 50))
  y += nameBlock(ctx, dir, pad, y, maxW, name, nSize, 2)
  y += Math.round(dir._s * 24)

  divider(ctx, dir, pad + maxW / 2, y, maxW)
  y += Math.round(dir._s * 32)

  y += priceBlock(ctx, dir, pad, y, saving, price, maxW)
  y += Math.round(dir._s * 26)

  // Only as many of the seller's lines as actually fit above the footer.
  const reserved = Math.round(dir._s * (wide ? 96 : 116))
  if (points.length) {
    const room = body - reserved - y
    const perLine = Math.round(dir._s * 25 * 1.32 + dir._s * 14)
    const fits = Math.max(0, Math.min(points.length, Math.floor(room / perLine)))
    if (fits > 0) y += pointList(ctx, dir, pad, y, maxW, points.slice(0, fits), Math.round(dir._s * 12))
  }

  const facts = [fulfilment, deliveryLine].filter(Boolean)
  if (facts.length && y + dir._s * 44 < body - reserved + dir._s * 30) {
    factRow(ctx, dir, pad, y, maxW, facts)
  }

  sellerLine(ctx, dir, pad, body - Math.round(dir._s * 34), logo, shopName, place, maxW)
  buyFooter(ctx, footerDirection, 0, body, w, footerH, qr, link)
}

// 3. What you get. The photograph with the seller's own benefit lines given
//    real room — this is the design for a seller who has written something.
function drawDetail({ ctx, w, h, pad, dir, name, price, saving, points, hero,
  logo, qr, link, shopName, place, fulfilment, deliveryLine, category, wide }) {
  const footerH = Math.round(h * (wide ? 0.2 : 0.125))
  const body = h - footerH
  const footerDirection = dir
  dir = editorialPalette(dir)
  ctx.fillStyle = dir.ground
  ctx.fillRect(0, 0, w, body)

  if (wide) {
    const colW = Math.round(w * 0.44)
    if (hero) cover(ctx, hero, 0, 0, colW, body, 0.42)
    else placeholder(ctx, dir, 0, 0, colW, body, name)
    scrim(ctx, colW - Math.round(dir._s * 70), 0, Math.round(dir._s * 70), body, 'rgba(0,0,0,0)', dir.ground, 'across')

    const x = colW + Math.round(dir._s * 46)
    const maxW = w - x - pad
    let y = pad
    y += eyebrow(ctx, dir, x, y, category)
    y += Math.round(dir._s * 4)
    y += nameBlock(ctx, dir, x, y, maxW, name, Math.round(dir._s * 38), 2)
    y += Math.round(dir._s * 18)
    y += priceBlock(ctx, dir, x, y, saving, price, maxW)
    y += Math.round(dir._s * 22)

    // A landscape poster is short. Only draw the benefit lines that actually
    // fit above the bottom band, rather than running them under it.
    const facts = [fulfilment, deliveryLine].filter(Boolean)
    const band = Math.round(dir._s * (facts.length ? 124 : 70))
    if (points.length) {
      const perLine = Math.round(dir._s * 25 * 1.32 + dir._s * 10)
      const fits = Math.max(0, Math.min(points.length, Math.floor((body - band - y) / perLine)))
      if (fits > 0) pointList(ctx, dir, x, y, maxW, points.slice(0, fits), Math.round(dir._s * 10))
    }

    if (facts.length) factRow(ctx, dir, x, body - band + Math.round(dir._s * 14), maxW, facts)
    sellerLine(ctx, dir, x, body - Math.round(dir._s * 36), logo, shopName, place, maxW)
    buyFooter(ctx, footerDirection, 0, body, w, footerH, qr, link)
    return
  }

  const maxW = w - pad * 2
  const bottomStuff = Math.round(dir._s * 120)
  const shown = points.slice(0, 4)
  // The panel is sized to the benefits it holds, not to the room below the
  // price. It used to take everything left over, so a product with one or
  // two benefits printed a tall empty band above the footer.
  const panelH = shown.length ? Math.round(dir._s * (88 + shown.length * 57)) : 0

  // Measure the words on a scratch canvas first, then give the photograph
  // whatever they do not need. Fixing the photograph at a share of the
  // poster was what left that band empty; the picture earns the space.
  let textH = Math.round(dir._s * 10)
  try {
    const scratch = document.createElement('canvas')
    scratch.width = w
    scratch.height = Math.max(1, body)
    const m = scratch.getContext('2d')
    textH += eyebrow(m, dir, pad, textH, category)
    textH += Math.round(dir._s * 6)
    textH += nameBlock(m, dir, pad, textH, maxW, name, Math.round(dir._s * 48), 2)
    textH += Math.round(dir._s * 20)
    textH += priceBlock(m, dir, pad, textH, saving, price, maxW)
    textH += Math.round(dir._s * 30)
  } catch {
    // Without a second canvas, fall back to the old fixed share.
    textH = body - bottomStuff - panelH - Math.round(body * 0.36)
  }

  const slack = body - bottomStuff - panelH - textH
  const imgH = Math.max(Math.round(body * 0.36), Math.min(Math.round(body * 0.60), slack))

  if (hero) cover(ctx, hero, 0, 0, w, imgH, 0.38)
  else placeholder(ctx, dir, 0, 0, w, imgH, name)
  scrim(ctx, 0, imgH - Math.round(dir._s * 190), w, Math.round(dir._s * 190), 'rgba(0,0,0,0)', dir.ground)

  let y = imgH + Math.round(dir._s * 10)
  y += eyebrow(ctx, dir, pad, y, category)
  y += Math.round(dir._s * 6)
  y += nameBlock(ctx, dir, pad, y, maxW, name, Math.round(dir._s * 48), 2)
  y += Math.round(dir._s * 20)
  y += priceBlock(ctx, dir, pad, y, saving, price, maxW)
  y += Math.round(dir._s * 30)

  const panelTop = y
  if (shown.length && body - bottomStuff - panelTop >= panelH) {
    ctx.save()
    ctx.fillStyle = dir.panel
    rounded(ctx, pad, panelTop, maxW, panelH, Math.round(dir._s * 18)); ctx.fill()
    ctx.restore()

    const inset = Math.round(dir._s * 28)
    let py = panelTop + inset
    py += eyebrow(ctx, dir, pad + inset, py, 'What you get')
    py += Math.round(dir._s * 10)
    pointList(ctx, dir, pad + inset, py, maxW - inset * 2, shown, Math.round(dir._s * 14))
  }

  const facts = [fulfilment, deliveryLine].filter(Boolean)
  if (facts.length) factRow(ctx, dir, pad, body - Math.round(dir._s * 110), maxW, facts)
  sellerLine(ctx, dir, pad, body - Math.round(dir._s * 32), logo, shopName, place, maxW)
  buyFooter(ctx, footerDirection, 0, body, w, footerH, qr, link)
}


// --- Approved clean promotional layouts ----------------------------------
// Modern editorial layouts, not the retired Emporium sheet. No invented
// claims, no fake discounts, no artificial inventory or delivery promises.
// Responsive at portrait, square and story export sizes.
// Height a block of text will take, worked out on a scratch canvas so the
// photograph can be given every pixel the words do not need.
function measureWith(w, h, draw) {
  const scratch = document.createElement('canvas')
  scratch.width = Math.max(1, w); scratch.height = Math.max(1, h)
  return draw(scratch.getContext('2d')) || 0
}

// Clean Catalogue, full bleed: the photograph fills the whole poster. A soft
// shadow at the top carries the shop and product name, a deeper one at the
// bottom carries the price, and the product stays clear in the middle.
function drawCatalogue({ ctx, w, h, pad, dir, name, price, saving, hero, qr, link, shopName, fulfilment, wide, car }) {
  const footerH = Math.round(h * (wide ? .19 : .13))
  const bodyH = h - footerH
  const s = dir._s
  const maxW = w - pad * 2
  const over = { ...dir, ink: '#FFFFFF', ink2: 'rgba(255,255,255,0.80)', accent: '#FFFFFF' }

  cover(ctx, hero, 0, 0, w, bodyH, 0.42)
  if (!car) vignette(ctx, w, bodyH, Math.min(0.35, dir.vignette || 0.3))

  // Top: shop name and product name.
  const tall = h / w > 1.6 ? 1.3 : 1
  const nameSize = Math.round(s * (wide ? 42 : 54) * tall)
  const top = pad * .8
  const nameLines = wide ? 2 : 3
  const headH = measureWith(w, bodyH, (m) => {
    const e = eyebrow(m, over, pad, 0, shopName || 'AVAILABLE ON ZAMARKET')
    return e + s * 10 + nameBlock(m, over, pad, 0, maxW, name, nameSize, nameLines)
  })
  shade(ctx, 0, 0, w, Math.min(bodyH * .55, top + headH + s * 140), 'down', car ? [[0, .6], [.6, .3], [1, 0]] : [[0, .82], [.6, .55], [1, 0]])
  withGlow(ctx, car ? s : 0, () => {
    const eyeH = eyebrow(ctx, { ...over, accent: 'rgba(255,255,255,0.86)' }, pad, top, shopName || 'AVAILABLE ON ZAMARKET')
    nameBlock(ctx, over, pad, top + eyeH + s * 10, maxW, name, nameSize, nameLines)
  })

  // Bottom: price, and one fact such as "In stock".
  const { h: priceH } = priceHeight(ctx, over, saving, price, maxW)
  if (car) {
    // A vehicle: the car stays bright. A light shadow only, the words carry
    // their own soft glow, and the facts sit in a frosted strip.
    const cols = wide ? 4 : 2
    const factsH = measureWith(w, 400, (m) => carFacts(m, dir, 0, 0, maxW, car.facts, { cols }))
    const hiH = car.highlights.length ? measureWith(w, 300, (m) => carHighlights(m, dir, 0, 0, maxW, car.highlights)) : 0
    const noteH = car.note ? s * 44 : 0
    const footH = priceH + (noteH ? noteH + s * 12 : 0) + (factsH ? factsH + s * 26 : 0) + (hiH ? hiH + s * 8 : 0)
    shade(ctx, 0, bodyH - footH - pad - s * 120, w, footH + pad + s * 120, 'down', [[0, 0], [.45, .34], [1, .62]])
    let y = bodyH - pad * .7 - footH
    withGlow(ctx, s, () => priceBlock(ctx, over, pad, y, saving, price, maxW))
    y += priceH + s * 12
    if (noteH) { glassChips(ctx, dir, pad, y, maxW, [car.note]); y += noteH + s * 12 }
    if (factsH) {
      ctx.fillStyle = 'rgba(0,0,0,0.34)'
      rounded(ctx, pad - s * 14, y - s * 8, maxW + s * 28, factsH + s * 10, s * 16); ctx.fill()
      carFacts(ctx, dir, pad, y, maxW, car.facts, { cols }); y += factsH + s * 26
    }
    if (hiH) withGlow(ctx, s, () => carHighlights(ctx, dir, pad, y, maxW, car.highlights))
    buyFooter(ctx, dir, 0, bodyH, w, footerH, qr, link)
    return
  }
  const facts = [fulfilment].filter(Boolean)
  const factH = facts.length ? s * 44 : 0
  const footH = priceH + (factH ? factH + s * 16 : 0)
  shade(ctx, 0, bodyH - footH - pad - s * 170, w, footH + pad + s * 170, 'down', [[0, 0], [.4, .62], [1, .9]])
  let y = bodyH - pad * .8 - footH
  priceBlock(ctx, over, pad, y, saving, price, maxW)
  y += priceH + s * 16
  if (factH) glassChips(ctx, dir, pad, y, maxW, facts)
  buyFooter(ctx, dir, 0, bodyH, w, footerH, qr, link)
}

// Editorial Split, full bleed: the photograph fills the whole poster and a
// shadow runs in from the left. The name, up to two of the seller's own
// selling points and the price sit on that shadow, the product shows on the
// right. On a tall poster the shadow rises from the bottom instead.
function drawSplit({ ctx, w, h, pad, dir, name, price, saving, hero, points, qr, link, shopName, fulfilment, wide, car }) {
  const footerH = Math.round(h * (wide ? .2 : .13))
  const bodyH = h - footerH
  const s = dir._s
  const over = { ...dir, ink: '#FFFFFF', ink2: 'rgba(255,255,255,0.86)', accent: '#FFFFFF' }
  const isWide = wide || w / h >= .9
  const list = (points || []).slice(0, 2)
  const label = shopName || 'ZAMARKET'

  if (isWide) {
    // Photo biased to the right so the product is not under the words.
    const r = Math.max(w / hero.width, bodyH / hero.height)
    const dw = hero.width * r, dh = hero.height * r
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, w, bodyH); ctx.clip()
    ctx.drawImage(hero, w - dw + (dw - w) * 0.15, (bodyH - dh) * 0.42, dw, dh)
    ctx.restore()
    const shadeW = Math.round(w * .72)
    shade(ctx, 0, 0, shadeW, bodyH, 'across', car ? [[0, .72], [.45, .55], [.75, .2], [1, 0]] : [[0, .86], [.45, .74], [.75, .32], [1, 0]])

    const x = pad, copyW = Math.round(w * .5) - pad
    let y = pad * .8
    y += eyebrow(ctx, { ...over, accent: 'rgba(255,255,255,0.86)' }, x, y, label)
    y += s * 12
    y += withGlow(ctx, car ? s : 0, () => nameBlock(ctx, over, x, y, copyW, name, Math.round(s * 42), car ? 2 : 3))
    y += s * 22
    const { h: priceH } = priceHeight(ctx, over, saving, price, copyW)
    const bottom = bodyH - pad * .7
    const room = bottom - priceH - s * 20 - y
    if (car) {
      const fh = measureWith(w, 400, (m) => carFacts(m, dir, 0, 0, copyW, car.facts, { cols: 2, size: 26 }))
      if (fh && room > fh) { carFacts(ctx, dir, x, y, copyW, car.facts, { cols: 2, size: 26 }); y += fh + s * 10 }
      if (car.highlights.length && bottom - priceH - s * 20 - y > s * 44) withGlow(ctx, s, () => carHighlights(ctx, dir, x, y, copyW, car.highlights.slice(0, 2)))
    } else if (list.length && room > s * 60) {
      const fits = Math.max(0, Math.min(list.length, Math.floor(room / (s * 25 * 1.32 * 2 + s * 16))))
      if (fits) pointList(ctx, over, x, y, copyW, list.slice(0, fits), s * 16)
    }
    withGlow(ctx, car ? s : 0, () => priceBlock(ctx, over, x, bottom - priceH, saving, price, copyW))
  } else if (car) {
    // A tall vehicle poster: the car fills the top two thirds untouched, the
    // name, price, facts with icons and highlights sit on a light shadow
    // underneath. The car is not darkened.
    cover(ctx, hero, 0, 0, w, bodyH, 0.4)
    const maxW = w - pad * 2
    const tall = h / w > 1.6 ? 1.2 : 1
    const nameSize = Math.round(s * 46 * tall)
    const nameH = measureWith(w, bodyH, (m) => nameBlock(m, over, pad, 0, maxW, name, nameSize, 2))
    const { h: priceH } = priceHeight(ctx, over, saving, price, maxW * .62)
    const factsH = measureWith(w, 400, (m) => carFacts(m, dir, 0, 0, maxW, car.facts, { cols: 2 }))
    const hiH = car.highlights.length ? measureWith(w, 300, (m) => carHighlights(m, dir, 0, 0, maxW, car.highlights)) : 0
    const gap = s * 18
    const blockH = nameH + gap + priceH + (factsH ? gap + factsH : 0) + (hiH ? gap + hiH : 0)
    const blockTop = bodyH - pad * .7 - blockH
    shade(ctx, 0, 0, w, Math.max(s * 200, bodyH * .13), 'down', [[0, .55], [.6, .25], [1, 0]])
    withGlow(ctx, s, () => eyebrow(ctx, { ...over, accent: 'rgba(255,255,255,0.9)' }, pad, pad * .8, label))
    const sh = bodyH - blockTop + s * 140
    shade(ctx, 0, bodyH - sh, w, sh, 'down', [[0, 0], [s * 140 / sh, .5], [1, .78]])
    let y = blockTop
    y += withGlow(ctx, s, () => nameBlock(ctx, over, pad, y, maxW, name, nameSize, 2)) + gap
    withGlow(ctx, s, () => priceBlock(ctx, over, pad, y, saving, price, maxW * .62))
    if (car.note) {
      ctx.save(); ctx.font = `600 ${Math.round(s * 18)}px ${dir.body}`
      const bw = ctx.measureText(car.note).width + s * 34; ctx.restore()
      glassChips(ctx, dir, w - pad - bw, y + (priceH - s * 40) / 2, bw + 1, [car.note])
    }
    y += priceH
    if (factsH) { y += gap; carFacts(ctx, dir, pad, y, maxW, car.facts, { cols: 2 }); y += factsH }
    if (hiH) { y += gap; withGlow(ctx, s, () => carHighlights(ctx, dir, pad, y, maxW, car.highlights)) }
  } else {
    cover(ctx, hero, 0, 0, w, bodyH, 0.36)
    const maxW = w - pad * 2
    const tall = h / w > 1.6 ? 1.3 : 1
    const nameSize = Math.round(s * 50 * tall)
    const pointsH = list.length ? measureWith(w, 600, (m) => pointList(m, over, pad, 0, maxW, list, s * 12)) : 0
    const { h: priceH } = priceHeight(ctx, over, saving, price, maxW)
    const nameH = measureWith(w, bodyH, (m) => nameBlock(m, over, pad, 0, maxW, name, nameSize, 2))
    const fulH = fulfilment ? s * 44 : 0
    const gap = s * 20
    const blockH = s * 30 + nameH + gap + (pointsH ? pointsH + gap : 0) + priceH + (fulH ? gap + fulH : 0)
    const blockTop = bodyH - pad * .8 - blockH
    // Shop name top-left on its own soft shadow.
    shade(ctx, 0, 0, w, Math.max(s * 240, bodyH * .16), 'down', [[0, .8], [.5, .5], [1, 0]])
    eyebrow(ctx, { ...over, accent: 'rgba(255,255,255,0.86)' }, pad, pad * .8, label)
    // The words on a shadow rising from the bottom.
    const sh = bodyH - blockTop + s * 200
    shade(ctx, 0, bodyH - sh, w, sh, 'down', [[0, 0], [s * 200 / sh, .72], [1, .92]])
    let y = blockTop + s * 30
    ctx.fillStyle = '#FFFFFF'; ctx.fillRect(pad, y - s * 18, s * 56, Math.max(2, s * 4))
    y += nameBlock(ctx, over, pad, y, maxW, name, nameSize, 2) + gap
    if (pointsH) { pointList(ctx, over, pad, y, maxW, list, s * 12); y += pointsH + gap }
    priceBlock(ctx, over, pad, y, saving, price, maxW)
    y += priceH + gap
    if (fulH) glassChips(ctx, dir, pad, y, maxW, [fulfilment])
  }
  buyFooter(ctx, dir, 0, bodyH, w, footerH, qr, link)
}

// A shadow with several stops, so it fades smoothly with no visible edge.
function shade(ctx, x, y, width, height, way, stops) {
  const g = way === 'across' ? ctx.createLinearGradient(x, y, x + width, y) : ctx.createLinearGradient(x, y, x, y + height)
  for (const [at, a] of stops) g.addColorStop(Math.min(1, Math.max(0, at)), `rgba(0,0,0,${a})`)
  ctx.fillStyle = g
  ctx.fillRect(x, y, width, height)
}

// Small frosted pills for facts like "In stock", readable on any photo.
function glassChips(ctx, dir, x, y, maxW, facts) {
  const fh = Math.round(dir._s * 40)
  ctx.save()
  ctx.textBaseline = 'middle'
  let cx = x
  for (const f of facts) {
    ctx.font = `600 ${Math.round(dir._s * 18)}px ${dir.body}`
    const bw = ctx.measureText(f).width + Math.round(dir._s * 34)
    if (cx + bw > x + maxW) break
    ctx.fillStyle = 'rgba(255,255,255,0.18)'
    rounded(ctx, cx, y, bw, fh, fh / 2); ctx.fill()
    ctx.fillStyle = '#FFFFFF'
    ctx.fillText(f, cx + Math.round(dir._s * 17), y + fh / 2 + 1)
    cx += bw + Math.round(dir._s * 10)
  }
  ctx.restore()
  return fh
}


// --- vehicles ---------------------------------------------------------------
// A vehicle poster shows the four facts every buyer asks first, each with a
// small drawn icon, then two or three standout features from the listing,
// and the price wording exactly as the seller gave it. Nothing is guessed.
function carInfo(product, wide) {
  if (product?.offering_type !== 'vehicle') return null
  const v = vehicleOf(product)
  const facts = [
    v.year && ['year', String(v.year)],
    v.mileage_km && ['mileage', km(v.mileage_km)],
    v.transmission && ['transmission', v.transmission],
    v.fuel && ['fuel', v.fuel],
  ].filter(Boolean)
  return { facts, highlights: standoutFeatures(v, wide ? 2 : 3), note: priceNote(v) }
}

const ICON_PATHS = {
  year: 'M4 6.5h16V20H4zM4 10.5h16M8.5 3.5v5M15.5 3.5v5',
  mileage: 'M3.5 16.5a8.5 8.5 0 1 1 17 0M12 16.5l4.2-4.8M7 16.5h.01M17 16.5h.01',
  transmission: 'M6 5v14M12 5v14M18 5v7M6 12h12',
  fuel: 'M5 20V5.5A1.5 1.5 0 0 1 6.5 4h6A1.5 1.5 0 0 1 14 5.5V20M3.5 20h12M5 10h9M14 8.5l3 2.5v6a1.5 1.5 0 0 0 3 0V9l-3-3',
  check: 'M5 12.5l4.5 4.5L19 7.5',
}

function drawIcon(ctx, key, x, y, size, colour) {
  if (typeof Path2D === 'undefined' || !ICON_PATHS[key]) return
  ctx.save()
  ctx.translate(x, y)
  ctx.scale(size / 24, size / 24)
  ctx.strokeStyle = colour
  ctx.lineWidth = 2.1
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'
  ctx.stroke(new Path2D(ICON_PATHS[key]))
  ctx.restore()
}

// The facts as a grid of icon + text, `cols` across. Returns the height used.
function carFacts(ctx, dir, x, y, maxW, facts, { cols = 2, colour = '#FFFFFF', size = 30 } = {}) {
  if (!facts?.length) return 0
  const s = dir._s
  const rowH = Math.round(s * (size + 22))
  const colW = maxW / cols
  const icon = Math.round(s * size)
  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.fillStyle = colour
  facts.forEach(([key, text], i) => {
    const cx = x + (i % cols) * colW
    const cy = y + Math.floor(i / cols) * rowH
    drawIcon(ctx, key, cx, cy + (rowH - icon) / 2 - s * 4, icon, colour)
    ctx.font = `700 ${Math.round(s * size * .82)}px ${dir.body}`
    const room = colW - icon - s * 26
    let t = String(text)
    while (t.length > 3 && ctx.measureText(t).width > room) t = t.slice(0, -2)
    if (t !== String(text)) t = `${t.trim()}…`
    ctx.fillText(t, cx + icon + s * 12, cy + rowH / 2 - s * 4)
  })
  ctx.restore()
  return Math.ceil(facts.length / cols) * rowH
}

// Standout features as one line of ticks, as many as fit.
function carHighlights(ctx, dir, x, y, maxW, list, colour = '#FFFFFF') {
  if (!list?.length) return 0
  const s = dir._s
  const size = Math.round(s * 23)
  const lineH = Math.round(s * 40)
  ctx.save()
  ctx.textBaseline = 'middle'
  ctx.fillStyle = colour
  ctx.font = `600 ${size}px ${dir.body}`
  let cx = x, cy = y, lines = 1
  for (const f of list) {
    const tw = ctx.measureText(f).width + s * 34
    if (cx + tw > x + maxW && cx > x) { if (lines === 2) break; cx = x; cy += lineH; lines++ }
    drawIcon(ctx, 'check', cx, cy + lineH / 2 - s * 11, s * 22, colour)
    ctx.fillText(f, cx + s * 28, cy + lineH / 2)
    cx += tw + s * 18
  }
  ctx.restore()
  return lines * lineH
}

// Readable white text on a lighter shadow: a soft glow behind the letters.
function withGlow(ctx, s, fn) {
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.6)'
  ctx.shadowBlur = Math.round(s * 18)
  ctx.shadowOffsetY = Math.round(s * 2)
  const out = fn()
  ctx.restore()
  return out
}

// Smaller angle shots should show the whole photograph, not crop off an end
// of the actual vehicle, appliance or boxed product. Keep a calm background
// inside the rounded tile where photograph aspect ratios do not match.
function containRounded(ctx, img, x, y, width, height, radius, ground) {
  if (!img) return
  ctx.save()
  rounded(ctx, x, y, width, height, radius)
  ctx.clip()
  ctx.fillStyle = ground
  ctx.fillRect(x, y, width, height)
  const scale = Math.min(width / img.width, height / img.height)
  const iw = img.width * scale
  const ih = img.height * scale
  ctx.drawImage(img, x + (width - iw) / 2, y + (height - ih) / 2, iw, ih)
  ctx.restore()
}

// 4. Several angles. One large photograph of the item and the rest beside it.
//    Only offered when the seller has photographed the thing more than once.
function drawGallery({ ctx, w, h, pad, dir, name, price, saving, shots, logo, qr,
  link, shopName, place, fulfilment, deliveryLine, category, wide, car }) {
  const footerH = Math.round(h * (wide ? 0.2 : 0.125))
  const body = h - footerH
  const maxW = w - pad * 2
  const r = Math.round(dir._s * 16)
  const tight = Math.round(dir._s * 8)

  const textH = Math.round(dir._s * (car ? (wide ? 250 : 330) : wide ? 230 : 300))
  const gridH = body - textH - pad

  // The other angles fill their tiles edge to edge, a narrow gap from the
  // main photo, and take a third of the width so they read as real photos.
  const extras = shots.slice(1, wide ? 3 : 4)
  if (extras.length) {
    const sideW = Math.round(maxW * (wide ? 0.3 : 0.34))
    const bigW = maxW - sideW - tight
    coverRounded(ctx, shots[0], pad, pad, bigW, gridH, r, 0.42)
    const cellH = Math.round((gridH - tight * (extras.length - 1)) / extras.length)
    extras.forEach((img, i) => {
      coverRounded(ctx, img, pad + bigW + tight, pad + i * (cellH + tight), sideW, cellH, r, 0.5)
    })
  } else {
    coverRounded(ctx, shots[0], pad, pad, maxW, gridH, r, 0.42)
  }

  let y = pad + gridH + Math.round(dir._s * (car ? 26 : 36))

  // The price sits on the right of the name block, so the two read as one line.
  const priceW = Math.round(maxW * 0.40)
  const nameW = maxW - priceW - Math.round(dir._s * 20)
  y += eyebrow(ctx, dir, pad, y, car ? (car.note || category) : category)
  y += Math.round(dir._s * 4)

  const nSize = Math.round(dir._s * (wide ? 36 : 44))
  const nameH = nameBlock(ctx, dir, pad, y, nameW, name, nSize, 2)
  priceBlock(ctx, dir, w - pad, y, saving, price, priceW, 'right')
  y += Math.max(nameH, Math.round(dir._s * 54)) + Math.round(dir._s * 22)

  if (car) {
    // Year, mileage, gearbox and fuel with their icons on one row, then the
    // standout features, in the poster's own ink colour.
    y += carFacts(ctx, dir, pad, y, maxW, car.facts, { cols: Math.max(2, Math.min(4, car.facts.length)), colour: dir.ink, size: 24 })
    if (car.highlights.length && y < body - Math.round(dir._s * 110)) carHighlights(ctx, dir, pad, y + Math.round(dir._s * 4), maxW, car.highlights, dir.ink2 || dir.ink)
  } else {
    const facts = [fulfilment, deliveryLine].filter(Boolean)
    if (facts.length) factRow(ctx, dir, pad, y, maxW, facts)
  }

  sellerLine(ctx, dir, pad, body - Math.round(dir._s * 30), logo, shopName, place, maxW)
  buyFooter(ctx, dir, 0, body, w, footerH, qr, link)
}

// 5. Quiet and expensive. Space is the whole idea; resist filling it.
function drawStatement({ ctx, w, h, pad, dir, name, price, saving, hero, logo, qr,
  link, shopName, place, fulfilment, category, wide }) {
  const footerH = Math.round(h * (wide ? 0.19 : 0.11))
  const body = h - footerH
  const margin = Math.round(w * (wide ? 0.09 : 0.13))

  ctx.fillStyle = dir.ground
  ctx.fillRect(0, 0, w, body)

  // A hairline frame well inside the edge. Nothing else here is decorative.
  ctx.save()
  ctx.strokeStyle = dir.accent
  ctx.globalAlpha = 0.26
  ctx.lineWidth = 1
  ctx.strokeRect(margin * 0.45, margin * 0.45, w - margin * 0.9, body - margin * 0.9)
  ctx.restore()

  const imgW = w - margin * 2
  const imgH = Math.round(body * (wide ? 0.46 : 0.42))
  const imgY = Math.round(body * (wide ? 0.10 : 0.12))
  if (hero) coverRounded(ctx, hero, margin, imgY, imgW, imgH, Math.round(dir._s * 4), 0.42)
  else placeholder(ctx, dir, margin, imgY, imgW, imgH, name)

  const cx = w / 2
  let y = imgY + imgH + Math.round(dir._s * 44)

  y += eyebrow(ctx, dir, cx, y, category, 'center', dir.ink2)
  y += Math.round(dir._s * 8)

  // Lighter weight than the other layouts: the point is restraint.
  y += nameBlock(ctx, dir, cx, y, imgW, name, Math.round(dir._s * (wide ? 34 : 42)), 2, 'center', dir.ink, 400)
  y += Math.round(dir._s * 26)

  divider(ctx, dir, cx, y, Math.round(dir._s * 150))
  y += Math.round(dir._s * 30)

  y += priceBlock(ctx, dir, cx, y, saving, price, imgW, 'center')
  y += Math.round(dir._s * 18)

  if (fulfilment && y + dir._s * 30 < body - dir._s * 70) {
    ctx.save()
    ctx.font = `500 ${Math.round(dir._s * 19)}px ${dir.body}`
    ctx.fillStyle = dir.ink2
    ctx.textAlign = 'center'
    ctx.textBaseline = 'top'
    ctx.fillText(fulfilment, cx, y)
    ctx.restore()
  }

  // Centre the signature by measuring it first.
  if (shopName) {
    ctx.save()
    ctx.font = `600 ${Math.round(dir._s * 20)}px ${dir.body}`
    const label = place ? `${shopName} · ${place}` : shopName
    const lw = ctx.measureText(label).width + (logo ? dir._s * 70 : 0)
    ctx.restore()
    sellerLine(ctx, dir, Math.max(margin, cx - lw / 2), body - Math.round(dir._s * 44), logo, shopName, place, imgW)
  }

  buyFooter(ctx, dir, 0, body, w, footerH, qr, link)
}

// --- the caption that goes with it ---------------------------------------
//
// Same rule as the poster: only what is true. The caption is what most people
// actually read, so an invented line here does more damage than one on the
// picture.
// A vehicle caption: what it is, the price as the seller words it, the facts,
// up to five standout features from the listing, where it is and the link.
function vehicleCaption({ product, store, link }) {
  const v = vehicleOf(product)
  const note = priceNote(v)
  const out = [`🚗 ${vehicleTitle(v, product?.name)}`]
  if (n(product?.price) > 0) out.push(`💰 ${money(n(product?.price), { whole: true })}${note ? ` · ${note}` : ''}`)
  const specs = [v.year, v.mileage_km && km(v.mileage_km), v.transmission, v.fuel, v.engine].filter(Boolean)
  if (specs.length) out.push(`📋 ${specs.join(' · ')}`)
  const feats = standoutFeatures(v, 5)
  if (feats.length) { out.push(''); out.push('✨ Highlights'); for (const f of feats) out.push(`• ${f}`) }
  const seller = tidy(store?.business_name || product?.vendor_name)
  const place = [v.location, seller].filter(Boolean).join(' · ')
  if (place) { out.push(''); out.push(`📍 ${place}`) }
  if (link) { out.push(''); out.push(`Photos, details and enquiries: ${link}`) }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

export function productCaption({ product, store = null, settings = {}, link }) {
  if (product?.offering_type === 'vehicle') return vehicleCaption({ product, store, link })
  if (product?.offering_type === 'lunch' && product.share_caption) return String(product.share_caption)
  const name = tidy(product?.name) || 'This item'
  const saving = savingOf(product)
  // No length limit here. A caption is read, not laid out, so the seller's
  // sentences go in whole — cutting them with "…" was leaving people halfway
  // through a thought with nothing to act on.
  const points = sellingPoints(product, 4)
  const shop = tidy(store?.business_name)
  const place = tidy(String(store?.town || store?.location || '').split(',')[0])

  const out = []
  out.push(`${name} — ${money(n(product?.price))}`)
  if (saving) out.push(`Was ${money(saving.was)}. You save ${money(saving.off)}.`)

  if (points.length) {
    out.push('')
    // Each line is a complete statement and gets a full stop, so the caption
    // reads as sentences rather than as fragments trailing off.
    for (const p of points) out.push(`• ${/[.!?]$/.test(p) ? p : `${p}.`}`)
  }

  const facts = product?.offering_type === 'vehicle' ? [] : [fulfilmentOf(product)]
  if (product?.offering_type !== 'vehicle' && String(settings?.delivery_included) === 'true') facts.push('Delivery included')
  if (shop) facts.push(place ? `From ${shop}, ${place}` : `From ${shop}`)
  out.push('')
  out.push(`${facts.join(' · ')}.`)
  out.push('ZaMarket confirms the next steps before payment.')

  // The link goes last and always, on its own line, with a plain instruction
  // in front of it. Most people here will never scan the QR code on the
  // poster — they tap a link. A caption without one wastes the post.
  if (link) {
    out.push('')
    out.push(`${product?.offering_type === 'vehicle' ? 'View vehicle and enquire' : 'Order here'}: ${link}`)
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}
