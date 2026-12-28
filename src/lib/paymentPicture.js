import { loadPosterFont, posterFont, wrapWords, W, H, INK, PAPER, VIOLET } from './brandPoster'
import { MARK_CREAM, MARK_VIOLET, MARK_BOX } from './posterKit'

// A payment we made, as a picture to post. The name is never given to this
// file: the soft grey shape is drawn, not a real name made blurry, so nobody
// can sharpen the picture and read it.
const kwacha = (v) => `K${Number(v || 0).toLocaleString('en-GB', { minimumFractionDigits: Number(v) % 1 ? 2 : 0, maximumFractionDigits: 2 })}`
const clean = (t) => String(t || '').replace(/^Bonus:\s*/i, 'Bonus: ').trim()
export function pictureLines(p) {
  if (p.payee_type !== 'reseller') { const n = (p.lines || []).length; return [[`For ${n} item${n === 1 ? '' : 's'} sold`, p.total]] }
  const L = (p.lines || []).map((l) => [/^Bonus:/i.test(l.label) ? clean(l.label) : `Commission: ${clean(l.label)}`, l.amount])
  return L.length > 4 ? [...L.slice(0, 3), [`And ${L.length - 3} more`, L.slice(3).reduce((t, x) => t + Number(x[1] || 0), 0)]] : L
}
function hidden(c, x, y, w, h) {
  c.save(); c.beginPath(); c.roundRect(x - 10, y - 10, w + 20, h + 20, 14); c.clip(); c.filter = 'blur(13px)'; c.fillStyle = '#7E838B'
  let at = x; for (const k of [0.3, 0.06, 0.4, 0.05]) { const s = w * k; if (k > 0.1) { c.beginPath(); c.roundRect(at, y + h * 0.16, s, h * 0.68, 12); c.fill() } at += s + w * 0.03 } c.restore()
}
export async function drawPayment(c, p) {
  await loadPosterFont(); const X = 76; const R = W - X
  c.fillStyle = PAPER; c.fillRect(0, 0, W, H); c.fillStyle = INK; c.fillRect(0, 0, W, 440)
  c.save(); c.translate(X - 6, 66); c.scale(96 / 728, 96 / 728); c.translate(-140, -330); c.translate(80, 314.286); c.scale(MARK_BOX.size / 679.545, MARK_BOX.size / 679.545)
  c.fillStyle = PAPER; c.fill(new Path2D(MARK_CREAM), 'evenodd'); c.fillStyle = VIOLET; c.fill(new Path2D(MARK_VIOLET), 'evenodd'); c.restore()
  const t = (s, x, y, w, size, col, a = 'left') => { c.font = posterFont(w, size); c.fillStyle = col; c.textAlign = a; c.textBaseline = 'alphabetic'; c.fillText(s, x, y) }
  t('ZaMarket', 180, 108, 800, 42, PAPER)
  t(p.payee_type === 'reseller' ? 'Affiliate paid' : 'Seller paid', X, 236, 700, 46, '#C2C8D0'); let size = 170; do { size -= 6; c.font = posterFont(800, size) } while (c.measureText(kwacha(p.total)).width > 640)
  t(kwacha(p.total), X, 236 + size * 0.98, 800, size, PAPER)
  c.save(); c.translate(862, 300); c.rotate(-0.12); c.strokeStyle = VIOLET; c.lineWidth = 9; c.beginPath(); c.roundRect(-140, -58, 280, 116, 18); c.stroke(); c.textBaseline = 'middle'; c.font = posterFont(800, 72); c.textAlign = 'center'; c.fillStyle = VIOLET; c.fillText('PAID', 0, 5); c.restore()
  t('Paid to', X, 520, 600, 32, '#6B7078'); hidden(c, X, 540, 480, 62)
  let y = 668; const row = (a, b, big) => {
    c.fillStyle = '#DCDAD4'; c.fillRect(X, y, R - X, 2); c.font = posterFont(big ? 800 : 700, 36); const L = wrapWords((s) => c.measureText(s).width, a, 660).slice(0, 2)
    L.forEach((l, i) => t(l, X, y + 54 + i * 44, big ? 800 : 700, 36, INK)); t(b, R, y + 54, 800, 36, INK, 'right'); y += 82 + (L.length - 1) * 44
  }
  const lines = pictureLines(p); lines.forEach(([a, b]) => row(a, kwacha(b))); if (lines.length > 1) row('Total', kwacha(p.total), true)
  c.fillStyle = '#DCDAD4'; c.fillRect(X, y, R - X, 2)
  const f = [['Date', new Date(p.paid_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lusaka' })], ['Sent by', p.method], ['Statement', p.number]]
  const fy = Math.max(y + 70, Math.min(1090, y + (1190 - y) / 2)); f.forEach(([a, b], i) => { const x = X + i * 320; t(a, x, fy, 600, 28, '#6B7078'); let s = 36; do { s -= 1; c.font = posterFont(800, s) } while (c.measureText(b).width > 296); t(b, x, fy + 46, 800, s, INK) })
  c.fillStyle = VIOLET; c.fillRect(0, H - 118, W, 118); t(p.payee_type === 'reseller' ? 'zamarket.shop/affiliates' : 'zamarket.shop/grow', X, H - 46, 800, 42, '#fff'); t('Name hidden for privacy', R, H - 48, 600, 28, '#fff', 'right')
}
export async function paymentPicture(p) {
  const el = document.createElement('canvas'); el.width = W; el.height = H; await drawPayment(el.getContext('2d'), p)
  return new Promise((ok, no) => el.toBlob((b) => (b ? ok(b) : no(new Error('The picture could not be made. Try again.'))), 'image/jpeg', 0.94))
}
