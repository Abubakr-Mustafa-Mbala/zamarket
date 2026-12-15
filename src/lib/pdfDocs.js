// ZaMarket's documents as PDFs: the receipt, the written agreement (Order
// ahead / We buy it for you) and the payout statement. The same code runs in
// the email sender (Netlify) and behind the download buttons on the site, so
// a downloaded copy is always the one that was emailed.
//
// Plain A4, white paper, ZaMarket's violet, and a QR code that opens the real
// record on zamarket.shop so anyone can check a document is genuine.
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import QRCode from 'qrcode'

const LOGO = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAABgCAIAAABt+uBvAAALwklEQVR42u3bd3RUVRoA8FveffNm0kNIIBlQQg/JUg/SJKt7YEVBERWleNalKCpVIqIILlINghQVWXCRuKurLC4rFpqUsIIQaYFAqElIAEkvM5lXbtk/ngxDRFkwQeO5NzmTf3LuZH5z7/d997sTGBreAMjx4wNJAgkkgSSQBJJAEkgCSSA5JJAEkkASSAJJIAkkgeSQQBJIAkkgCSSBJJAEkkMCSSAJJIEk0K94KLfyyTjnQoifNwfE+Ps3VQAuwDVmgwDC2nvjbxGQEMKiNCw01OFQwU0TQYAQqqiopIwCIDQUigCu+SsQcUF1XlWfgIQQQoinnxo1csQTjWKi+c0tIgEcDse+jIzH/zTSV+XpHv5438gXCNQCF5G9cP5T/PKBqrUYknoDZBjGqJFPLEidjzHijN0cMsKk8NKl2XNTi8sKE8P73h81S0PhQlw1m4K0rytWHfasR1CpNytI143k3nfOmvkKgsAyzZubBCPkq66eNHnKrt3pt4X87qGoVA2FMXHVbAQ6TlXv+KJkNhe0FoHqNotZltWs2W2LF6VGNoiklN5k5IEQIDR3furaT9ZFuhoPil4QrbZiwrpKEJJiK++Tohe8rLQWdep2BTHGXC7X66nzEtolUUtHCGGMAYTXiL12jmOUXWsDKsSxJi1t8dJlDqINiJrZ0tnbEnqN2G0J/dOS6RfMLAK1+pHmhRCc86kvpPTvP8BO8B6P91x+fmVFJYRQCGFaJhAAQEApo5RSStu0ad2qZYsaRkTVduzY/uK0GSY1/tgwpWvoUCaMGkkdQWVL6YIjns8U6Kg3dRCl9N5+9wwaeP/atWuPHDlyPPvk8ezsoqJi/+vnnPsxDcOMi4v95wdpECIAWICOeurkiQkTUwpLLnaNfLRP5GQuWI3aR4GOA55128vexFCBANYbIIdDLS0tvW/AoPyCAsMwMUYYY4TQVZHFpmTM5XQuXDC/U6dOlnlldSiKUlZWNuG5549mH20V3mNg1BwCnTVCD4FavnFoQ/EMKozayuu3CIhzsXdfBoQQIeRyOX+itsYIvTpz+oAB/al1JSshhChl017+y5avtrpDEh6LXtaANGWC2wEYQggB5IJ9Z2avK0opp+frYnPVeZBWFOX65bVlTRw/9qknRzPL9J9CIIRYIYsXLV6T9neHqgbjBvur1u6t/IcCCQAQAoghgQBVsaJj1ZvLrYK60wEAwF/wXxF8Pv3hhwauXPG206kFxmaiOtevXz9y9BjDMDDGXFAKTH897f8BIcJQ/eFp4zcCpBtG9zu6fvRhWkx0jEWtAB3Hgf0HBg8ZfuHCRUK+DysWpdSy7CWGFUUlBEIIfnunef8wTat5fLO3lr0R06hxYGAmhJw/XzB2/KSCgvMOh8PehpTSdgkJPXt2c2pOAETWseO7/rvbNM3rbuH6CkQpjQgPX7ZkUbvEJMu8UvJhjL3V1ZNTpn67/6DTqfmLqfHjnkl5bmJUw4Z2SWkavi1bt02aPKWg4Lx/idXdwA7NdYtbQhjjhQvmPfjgg4E6EEII0cyZc1aved/hcNg7yDCM4cOGLHz9teAgF7UszihnFGPcuk1C+6R2m7Zs9Xi8gaVDvQey98uUlEnjxz3LAuIOhFAh6ur30l6dPQ8hZL9mwzB69uj+zvKlwUFBgec4IQRnNL55i6ZN4r7cuNmiFNVlPLqlQLphDBvy6Nw5sxACga1Fomrbt29/dtwkXdcxxvYpt4nbvfrdvzaLb0Yt6xrWnCUmJhKCt23bASGsu5h964B0Xb/7ruQVy5cFBwddndTVE9nZI0Y97U9bjDFN095a9kbv5OTAEP7DBdm1a9fSktK9+zIwxnVkdIuATNNs27bN6lUr3E3cgStCUZSy0tJRTz6z/8ABf9pijM14+cURI56oUVsrRMUI+Q9xQgiMUa9ePbKzT2RlHaujgH0rgCilDaOi3l21vEPHjoErwj5PTE6Zuv7TDZqm+duPw4cNmTlzBgTCvw0xxh6PZ9GiJeUVFW0T2vrbkkIIp9PZs0f3PXv25ucX1EXir3MgzjkhZOmShf369auRthRCFi5avPTNt1VVtTeIrus9undbsXxZSEiwfxsihDgXz0+dlrpg0fYd6e3bJ7Vs2Zoz6p8/PCKyS+eOW7ZuKysrs0NYvQGyC5kZ018aPXpE4H6xQ8/atZ9MmTrNhmCM6breonnzd1e9Ex8f79+GdoJ76+3lCxcu0TTN5/Pt2bP3ruRejRrH+tcRZyw2zt2qZfMvNm7SdaN2E38dAgkhDMMcNfLPr0x/yb7ZuPKsipJ5OHP8xBSfroeGhISFht5+W9O+ff8wf96cDh06UMuEl4dCtI1ffjlp8hRKqd2TLC4uycw82u+ePqEhoVfiEWctW7WKjAjfvGWrEKIWA3adnMXsex5d1/vfd++a91YGB12VtuweSHl5+cWL3zmdWkhIiMvlUlWVqHZXhInLLxsiJSvr6COPDsvNzQuMwT6f/vCgB1auXO7UrpxyIYQI41mz572WulBRlNoyqk0gIQRljFoWISQ4OLhLl07L31zStGkTSimEEGMMIAYACm7pum6aZrXPV1RUeKmwqKioqLyivLKystJT5any6IZ++TIDZ3y7/3DmEVVVL/euEYQQCGCY5nMTxs2Z9ap9X+uPVhZlY8dOWPP+B5rmqJX6qBaA7MRsUerUtObN45Pv7NW5c8cunTvFxzdTHS4AALV0r9ebm5d34sTJs7k5Oblnz+bm5J07V1Xh5RRyC3CKFK4R4VJhkIpcCOKAjr1CFGL3N0zh03mVwatM7rW4qTPP66lznx4zhgb0khRFKS0tHfPMhPT0XdU+n2EYhJCfUyX9LCDOuWlaqkqaNHHffVdy/3v7devWNTwiCgAguFVYWJR1LOvQ4cz9h/YfPpJ56WIJ05FGIyJI0wi1cbgaG6Y0ClMahSoxoaSxhkIxxAgqP97fERxwLigXjALD5NVbi5ccph+l/W11//sGWKYv8NBrmmZubt7hzCO7d3+zfWd6bm6erus3J3WTQIwxy7LCwsKSk+8c+tjg5N69IhtEAwAs05d17PjO9PSdu3Z9eyDDW2FiIySGtHa7kuKcSW4tsQG5XUUuBSoAAA4EExYXlAmLA8YBY4LWuA60/0gFqgggCDECGEKEAFagavDqtPOjS8MOfvh+2h13dA984wKu/ERJceHuPXu3bNm2I31nTk6eaZqqqv7/me6GgTjnpmm64+IGPzJo+LCh7dq1ZYyVlJScOZtz6HDmhs8/25uxT69iDUmLdqF9EoL6xGqJCiQQIi8rLbXyq9glDyvysGIPK/KyclN4Le4zRbXJq01RbQkfF9e4GkNQIVBToYsgJ4FOFbkI0Jw4tJqVHancFBvbaOAD90eEhxFCIiIiIiPt78iGUQ2CgoKdTs0O/15Pxdavtn/88bod6buKi4sxVhTl+gvqBoDsFnJ0TPSQwQ8PGzY0KMj5zd59X3/9zdGsrLy8c5WeCq+3uqHSolP4A62Cfh9B3JXs0kXjWKF5qsTKLaG5HlZEhcmExYTJAA34kAqEAH7/aH9d44MLl7+AAEDYNz8CCAiQAlXGmGGYQnCEkKIohBBFUQhRHA5HTHS02+2Oi2vcxO1u3bpV+/ZJkRGR587lb9y0+V/r/n006xjn4qeZbgAoODioR/duHTu2tyyakbH/4MFDZRUV1LKwggl2RKstOoQMjHG0/M7IzjcOXjCyvLzU5F4BOATI3hoBHHVYmgY+ci44Z3a55HQ6XS5XXGzjpKTExMR27tjYnLy8DRs+P3X6jGEYtQCUkNAWAHDm9JnyigqMsV1rQAgF4GG40e3ObsXW2ULzpI9X2redEKA6tbi56oxzTikVQoSEhDRt6o5v1uxsTu7p02d+LCrdABBjTAhxzUQgAGeCQoAQxL8qlOsegxjj9qVmLfSkf2IWOxaAejXs2vW6h1v5IU4ggSSQBJJAEkgCSSAJJIcEkkASSAJJIAkkgSSQHBJIAkkgCSSBJJAEkkBySCAJJIEk0C85/gdjs8zRQj53EgAAAABJRU5ErkJggg=='
const SITE = 'https://zamarket.shop'
const VIOLET = rgb(109 / 255, 74 / 255, 224 / 255)
const INK = rgb(23 / 255, 21 / 255, 31 / 255)
const MUTED = rgb(107 / 255, 104 / 255, 120 / 255)
const LINE = rgb(227 / 255, 224 / 255, 236 / 255)
const GREEN = rgb(31 / 255, 157 / 255, 85 / 255)
const W = 595.28, H = 841.89, M = 46

const b64bytes = (s) => {
  if (typeof globalThis.Buffer !== 'undefined') return Uint8Array.from(globalThis.Buffer.from(s, 'base64'))
  const bin = atob(s); const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}
// The standard PDF fonts only know Western characters: anything else becomes
// its nearest plain form so nothing is dropped or breaks the file.
const clean = (s) => String(s ?? '')
  .replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-')
  .replace(/…/g, '...').replace(/[✓✔]/g, '').replace(/ /g, ' ')
  .replace(/[^\x0A\x20-\x7E -ÿ•]/g, '')
export const kwacha = (n) => 'K' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const day = (t) => (t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lusaka' }) : '')
const stamp = (t) => (t ? new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Lusaka' }) : '')

async function start(title, subLines) {
  const doc = await PDFDocument.create()
  doc.setTitle(clean(title)); doc.setAuthor('ZaMarket'); doc.setCreator('zamarket.shop')
  const f = { r: await doc.embedFont(StandardFonts.Helvetica), b: await doc.embedFont(StandardFonts.HelveticaBold) }
  const logo = await doc.embedPng(b64bytes(LOGO))
  const ctx = { doc, f, logo, page: null, y: 0 }
  newPage(ctx, title, subLines)
  return ctx
}
function newPage(ctx, title, subLines) {
  const p = ctx.doc.addPage([W, H]); ctx.page = p
  p.drawImage(ctx.logo, { x: M, y: H - M - 34, width: 34, height: 34 })
  p.drawText('ZaMarket', { x: M + 44, y: H - M - 16, size: 16, font: ctx.f.b, color: INK })
  p.drawText('zamarket.shop  -  Lusaka, Zambia', { x: M + 44, y: H - M - 30, size: 8.5, font: ctx.f.r, color: MUTED })
  const t = clean(title).toUpperCase()
  p.drawText(t, { x: W - M - ctx.f.b.widthOfTextAtSize(t, 16), y: H - M - 14, size: 16, font: ctx.f.b, color: VIOLET })
  ;(subLines || []).forEach((s, i) => { const x = clean(s); p.drawText(x, { x: W - M - ctx.f.r.widthOfTextAtSize(x, 9), y: H - M - 30 - i * 12, size: 9, font: ctx.f.r, color: MUTED }) })
  p.drawRectangle({ x: M, y: H - M - 56, width: W - 2 * M, height: 2.2, color: VIOLET })
  ctx.y = H - M - 74
  ctx.title = title; ctx.subLines = subLines
}
function room(ctx, need) { if (ctx.y - need < M + 90) newPage(ctx, ctx.title, ctx.subLines) }

function wrap(font, text, size, width) {
  const out = []
  for (const para of clean(text).split('\n')) {
    let line = ''
    for (const word of para.split(/\s+/)) {
      const t = line ? line + ' ' + word : word
      if (font.widthOfTextAtSize(t, size) <= width) line = t
      else { if (line) out.push(line); line = word }
    }
    out.push(line)
  }
  return out
}
function text(ctx, s, { x = M, size = 10, font = 'r', color = INK, width = W - 2 * M, gap = 3 } = {}) {
  const lines = wrap(ctx.f[font], s, size, width)
  room(ctx, lines.length * (size + gap))
  for (const l of lines) { ctx.page.drawText(l, { x, y: ctx.y - size, size, font: ctx.f[font], color }); ctx.y -= size + gap }
}
// A row of labelled boxes, like the cards on the designs.
function boxes(ctx, items, { height } = {}) {
  const gap = 10, n = items.length, w = (W - 2 * M - gap * (n - 1)) / n
  const bodies = items.map((it) => (it.lines || []).flatMap((l) => wrap(ctx.f[l.bold ? 'b' : 'r'], l.t, l.size || 9.5, w - 20).map((t) => ({ ...l, t }))))
  const h = height || Math.max(...bodies.map((b, i) => 26 + b.reduce((s, l) => s + (l.size || 9.5) + 4, 0) + (items[i].stamp ? 24 : 0))) + 6
  room(ctx, h + 8)
  items.forEach((it, i) => {
    const x = M + i * (w + gap), top = ctx.y
    ctx.page.drawRectangle({ x, y: top - h, width: w, height: h, borderColor: LINE, borderWidth: 1 })
    ctx.page.drawText(clean(it.label).toUpperCase(), { x: x + 10, y: top - 16, size: 7.5, font: ctx.f.b, color: MUTED })
    let y = top - 30
    for (const l of bodies[i]) {
      const size = l.size || 9.5
      ctx.page.drawText(l.t, { x: x + 10, y: y - size + 8, size, font: ctx.f[l.bold ? 'b' : 'r'], color: l.color || INK })
      y -= size + 4
    }
    if (it.stamp) {
      const sw = ctx.f.b.widthOfTextAtSize(it.stamp, 10) + 14
      ctx.page.drawRectangle({ x: x + 10, y: y - 12, width: sw, height: 17, borderColor: it.stampColor || GREEN, borderWidth: 1.4 })
      ctx.page.drawText(it.stamp, { x: x + 17, y: y - 7, size: 10, font: ctx.f.b, color: it.stampColor || GREEN })
    }
  })
  ctx.y -= h + 12
}
function table(ctx, cols, rows) {
  const widths = cols.map((c) => c.w * (W - 2 * M))
  const head = () => {
    room(ctx, 40)
    let x = M
    cols.forEach((c, i) => { const t = clean(c.label).toUpperCase(); const tw = ctx.f.b.widthOfTextAtSize(t, 7.5); ctx.page.drawText(t, { x: c.right ? x + widths[i] - tw - 4 : x + 4, y: ctx.y - 10, size: 7.5, font: ctx.f.b, color: MUTED }); x += widths[i] })
    ctx.y -= 16
    ctx.page.drawLine({ start: { x: M, y: ctx.y }, end: { x: W - M, y: ctx.y }, thickness: 1, color: LINE })
    ctx.y -= 4
  }
  head()
  for (const r of rows) {
    const cells = cols.map((c, i) => wrap(ctx.f[c.bold ? 'b' : 'r'], r[c.key] ?? '', 9.5, widths[i] - 8))
    const note = r.note ? wrap(ctx.f.r, r.note, 8.5, widths[0] + (widths[1] || 0) - 8) : []
    const hgt = Math.max(...cells.map((c) => c.length)) * 13 + note.length * 11 + 10
    if (ctx.y - hgt < M + 90) { newPage(ctx, ctx.title, ctx.subLines); head() }
    let x = M
    cols.forEach((c, i) => {
      cells[i].forEach((t, k) => { const tw = ctx.f[c.bold ? 'b' : 'r'].widthOfTextAtSize(t, 9.5); ctx.page.drawText(t, { x: c.right ? x + widths[i] - tw - 4 : x + 4, y: ctx.y - 12 - k * 13, size: 9.5, font: ctx.f[c.bold ? 'b' : 'r'], color: INK }) })
      x += widths[i]
    })
    const below = Math.max(...cells.map((c) => c.length)) * 13
    note.forEach((t, k) => ctx.page.drawText(t, { x: M + 4, y: ctx.y - 12 - below - k * 11, size: 8.5, font: ctx.f.r, color: VIOLET }))
    ctx.y -= hgt
    ctx.page.drawLine({ start: { x: M, y: ctx.y + 2 }, end: { x: W - M, y: ctx.y + 2 }, thickness: 0.6, color: LINE })
  }
  ctx.y -= 8
}
function totals(ctx, rows) {
  const x0 = W / 2 + 20
  room(ctx, rows.length * 20 + 20)
  rows.forEach(([label, value, grand]) => {
    if (grand) { ctx.page.drawRectangle({ x: x0, y: ctx.y - 2, width: W - M - x0, height: 1.6, color: INK }); ctx.y -= 8 }
    const size = grand ? 13 : 10, font = grand ? ctx.f.b : ctx.f.r
    ctx.page.drawText(clean(label), { x: x0, y: ctx.y - size, size, font, color: INK })
    const v = clean(value); ctx.page.drawText(v, { x: W - M - font.widthOfTextAtSize(v, size), y: ctx.y - size, size, font, color: INK })
    ctx.y -= size + 9
  })
  ctx.y -= 6
}
async function footer(ctx, url, note) {
  const pages = ctx.doc.getPages()
  const qr = await QRCode.toDataURL(url, { margin: 0, width: 260 })
  const img = await ctx.doc.embedPng(b64bytes(qr.split(',')[1]))
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: M + 74 }, end: { x: W - M, y: M + 74 }, thickness: 1, color: LINE })
    p.drawText('ZaMarket  -  zamarket.shop  -  hello@zamarket.shop  -  WhatsApp 096 189 0260', { x: M, y: M + 22, size: 8, font: ctx.f.r, color: MUTED })
    p.drawText(clean(note), { x: M, y: M + 10, size: 8, font: ctx.f.r, color: MUTED })
    if (pages.length > 1) p.drawText('Page ' + (i + 1) + ' of ' + pages.length, { x: M, y: M + 34, size: 8, font: ctx.f.r, color: MUTED })
    p.drawImage(img, { x: W - M - 62, y: M + 4, width: 62, height: 62 })
    p.drawText('Scan to check', { x: W - M - 128, y: M + 38, size: 8, font: ctx.f.r, color: MUTED })
    p.drawText('this is genuine', { x: W - M - 128, y: M + 27, size: 8, font: ctx.f.r, color: MUTED })
  })
}
const heading = (ctx, t) => { room(ctx, 30); ctx.y -= 4; text(ctx, t, { size: 11.5, font: 'b' }); ctx.y -= 2 }
const METHOD = { airtel_money: 'Airtel Money', mtn_money: 'MTN Mobile Money', zamtel_money: 'Zamtel Money', cash: 'Cash', card: 'Card', bank: 'Bank transfer', mobile_money: 'Mobile money' }
const method = (m) => METHOD[m] || String(m || 'Mobile money').replace(/_/g, ' ')

// --- receipt ---------------------------------------------------------------
// r: { number, order_number, issued_at, method, reference, verify_code,
//      buyer: { name, phone, email, address }, items: [{ name, seller, qty, price, amount, note }],
//      subtotal, discount, delivery_fee, total }
export async function receiptPdf(r) {
  const ctx = await start('Receipt', ['No. ' + r.number + '  -  Order ' + r.order_number, 'Paid ' + stamp(r.issued_at)])
  boxes(ctx, [
    { label: 'Billed to', lines: [{ t: r.buyer?.name || '', bold: true }, { t: [r.buyer?.phone, r.buyer?.email].filter(Boolean).join('  -  ') }, { t: r.buyer?.address || '' }] },
    { label: 'Payment', lines: [{ t: method(r.method) }, ...(r.reference ? [{ t: 'Reference ' + r.reference }] : [])], stamp: 'PAID' },
  ])
  table(ctx, [
    { key: 'name', label: 'Item', w: 0.44, bold: true }, { key: 'seller', label: 'Sold by', w: 0.2 },
    { key: 'qty', label: 'Qty', w: 0.08, right: true }, { key: 'price', label: 'Price', w: 0.14, right: true }, { key: 'amount', label: 'Amount', w: 0.14, right: true },
  ], (r.items || []).map((i) => ({ name: i.name, seller: i.seller || 'ZaMarket', qty: String(i.qty), price: kwacha(i.price), amount: kwacha(i.amount), note: i.note })))
  const rows = [['Subtotal', kwacha(r.subtotal)]]
  if (Number(r.discount) > 0) rows.push(['Discount', '-' + kwacha(r.discount)])
  rows.push(['Delivery', Number(r.delivery_fee) > 0 ? kwacha(r.delivery_fee) : 'Included'])
  rows.push(['Total paid', kwacha(r.total), true])
  totals(ctx, rows)
  boxes(ctx, [{ label: 'Good to know', lines: [{ t: 'Keep this receipt for returns and questions.' + ((r.items || []).some((i) => i.note) ? ' Your written agreements for the items you ordered ahead or asked us to buy for you come with it.' : ''), size: 9 }, { t: 'If anything is wrong, WhatsApp 096 189 0260 with the order number.', size: 9 }] }])
  await footer(ctx, SITE + '/order/' + r.order_number + (r.verify_code ? '?v=' + r.verify_code : ''), 'This receipt was issued electronically and is valid without a signature.')
  return ctx.doc.save()
}

// --- agreement -------------------------------------------------------------
// a: the shape get_agreement returns (plus view_key for the QR).
export async function agreementPdf(a) {
  const salam = a.kind === 'salam'
  const ctx = await start(salam ? 'Order ahead agreement' : 'We-buy-it-for-you agreement',
    [(salam ? 'Salam' : 'Wakala') + '  -  No. ' + a.ref, 'Order ' + a.order_number + '  -  Made ' + day(a.paid_at)])
  boxes(ctx, [
    { label: 'Buyer', lines: [{ t: a.buyer_name || '', bold: true }, { t: [a.buyer_phone, a.buyer_email].filter(Boolean).join('  -  ') }] },
    { label: 'Seller', lines: [{ t: a.seller_name || '', bold: true }, { t: 'Selling through ZaMarket' }] },
  ])
  boxes(ctx, salam ? [
    { label: 'Price, paid in full', lines: [{ t: kwacha(a.price), bold: true, size: 13 }, { t: 'on ' + day(a.paid_at) }] },
    { label: 'Deliver by', lines: [{ t: day(a.deliver_by), bold: true, size: 13 }, { t: a.deliver_to ? 'to ' + a.deliver_to : '' }] },
  ] : [
    { label: 'Paid', lines: [{ t: kwacha(a.price), bold: true, size: 13 }, { t: 'on ' + day(a.paid_at) }] },
    { label: 'Made up of', lines: [{ t: 'Item money ' + kwacha(a.item_cost) }, { t: 'Service fee ' + kwacha(a.service_fee) }] },
  ])
  boxes(ctx, [{ label: 'Item', lines: [{ t: a.quantity + ' x ' + a.item_name, bold: true }, ...(a.item_spec ? [{ t: a.item_spec }] : [])] }])
  heading(ctx, 'Terms')
  ;(a.terms || []).forEach((t, i) => { room(ctx, 30); const before = ctx.y; text(ctx, t, { x: M + 16, width: W - 2 * M - 16, size: 9.6 }); ctx.page.drawText(String(i + 1) + '.', { x: M, y: before - 9.6, size: 9.6, font: ctx.f.b, color: INK }); ctx.y -= 4 })
  room(ctx, 150)
  heading(ctx, 'Agreed by')
  boxes(ctx, [
    { label: 'Seller', lines: [{ t: a.seller_name || '', bold: true }, { t: 'Agreed electronically on ' + stamp(a.seller_agreed_at) + ', by ' + (salam ? "switching this item to Order ahead and ticking the seller's promise" : 'listing this item as We buy it for you') + (a.seller_signer ? ' (account: ' + a.seller_signer + ')' : ''), size: 8.5, color: MUTED }, { t: 'Agreed', bold: true, color: GREEN }] },
    { label: 'Buyer', lines: [{ t: a.buyer_name || '', bold: true }, { t: 'Agreed electronically on ' + stamp(a.buyer_agreed_at) + ', at checkout, by ticking "I have read and agree to the ' + (salam ? 'Order ahead' : 'We-buy-it-for-you') + ' agreement"', size: 8.5, color: MUTED }, { t: 'Agreed', bold: true, color: GREEN }] },
    { label: 'Witnessed by', lines: [{ t: 'ZaMarket', bold: true }, { t: 'Price received in full on ' + stamp(a.paid_at) + '. Agreement written and sent to both sides the same day.', size: 8.5, color: MUTED }, { t: 'Recorded', bold: true, color: GREEN }] },
  ])
  await footer(ctx, SITE + '/agreement/' + a.ref + (a.view_key ? '?k=' + a.view_key : ''), 'Both sides received this agreement by email. It cannot be changed after it was made.')
  return ctx.doc.save()
}

// --- payout statement ------------------------------------------------------
export async function statementPdf(s) {
  const affiliate = s.payee_type === 'reseller'
  const ctx = await start('Payout statement', ['No. ' + s.number + '  -  ' + (affiliate ? 'Affiliate' : 'Seller'), 'Paid ' + day(s.paid_at)])
  boxes(ctx, [
    { label: 'Paid to', lines: [{ t: s.payee_name || '', bold: true }, { t: [s.payee_code ? 'Affiliate code ' + s.payee_code : null, s.payee_phone].filter(Boolean).join('  -  ') }] },
    { label: 'Payment', lines: [{ t: method(s.method) }, ...(s.reference ? [{ t: 'Reference ' + s.reference }] : [])], stamp: 'PAID' },
  ])
  const lines = s.lines || []
  if (affiliate) {
    table(ctx, [{ key: 'order', label: 'Order', w: 0.12 }, { key: 'date', label: 'Date', w: 0.14 }, { key: 'label', label: 'Item', w: 0.44 }, { key: 'sale', label: 'Sale', w: 0.15, right: true }, { key: 'amount', label: 'Commission', w: 0.15, right: true }],
      lines.map((l) => ({ order: String(l.order_number ?? ''), date: l.date ? new Date(l.date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : '', label: l.label, sale: l.sale == null ? '' : kwacha(l.sale), amount: kwacha(l.amount) })))
  } else {
    table(ctx, [{ key: 'order', label: 'Order', w: 0.11 }, { key: 'label', label: 'Item', w: 0.41 }, { key: 'sale', label: 'Sale', w: 0.16, right: true }, { key: 'fee', label: 'ZaMarket', w: 0.16, right: true }, { key: 'amount', label: 'You receive', w: 0.16, right: true }],
      lines.map((l) => ({ order: String(l.order_number ?? ''), label: l.label, sale: l.sale == null ? '' : kwacha(l.sale), fee: l.sale == null ? '' : kwacha(l.fee), amount: kwacha(l.amount) })))
  }
  totals(ctx, [['Total paid', kwacha(s.total), true]])
  boxes(ctx, [{ label: 'How this was worked out', lines: [{ t: affiliate ? 'Commission is paid on completed orders, after the 24-hour waiting time. Nothing was deducted.' : 'You receive what you asked for on each item; ZaMarket\'s share was added on top of your price. Order ahead and We-buy-it-for-you lines are paid when the buyer pays.', size: 9 }, { t: 'Keep this statement for your records; a copy stays in your ZaMarket dashboard.', size: 9 }] }])
  await footer(ctx, SITE + (affiliate ? '/sell/commissions' : '/vendor/payouts'), 'Issued electronically by ZaMarket. Valid without a signature.')
  return ctx.doc.save()
}

// Turn the bytes into a download in the browser.
export function downloadPdf(bytes, filename) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
  const a = document.createElement('a'); a.href = url; a.download = filename
  document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
}

export const docFilename = (type, d) => ({
  receipt: `ZaMarket receipt ${d.number}.pdf`,
  agreement: `ZaMarket agreement ${d.ref}.pdf`,
  statement: `ZaMarket payout statement ${d.number}.pdf`,
}[type])
export const buildDoc = (type, d) => ({ receipt: receiptPdf, agreement: agreementPdf, statement: statementPdf }[type])(d)
