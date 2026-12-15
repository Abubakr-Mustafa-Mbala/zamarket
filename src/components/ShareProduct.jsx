import { useEffect, useRef, useState } from 'react'
import { Modal, useToast } from './ui'
import { sharePicture } from '../lib/shareCard'
import ProductPhotoPicker from './ProductPhotoPicker'
import { tagLink } from '../lib/channel'
import { useAuth } from '../lib/auth'
import { track } from '../lib/traffic'
import {
  renderProductPoster, productCaption, recommendedDesign,
  PRODUCT_FORMATS, PRODUCT_DESIGNS, shotsOf, sellingPoints, savingOf,
} from '../lib/productPoster'

// Share a PRODUCT — one item, one price, one reason to tap.
//
// This is the other half of the pair: ShareStore argues for the business,
// this argues for the thing. Same art direction underneath (posterKit), so a
// seller's shop post and their product posts look like the same business,
// but the layouts are built around a price rather than a brand.
//
// Nothing on the poster is invented. What the seller has not entered simply
// does not appear, and the warning below tells them what is missing so they
// can go and fix it rather than wonder why the poster looks thin.
// Where this poster is going. The link and the QR code are tagged with it, so
// a completed order can be traced back to the platform it came from — which
// is the only way to find out whether the status posts or the Facebook posts
// are actually doing the work.
// Choosing where it goes also picks the right size, so there is one choice to
// make, not two. The size can still be changed under "More options".
const POST_TO = [
  ['status', 'WhatsApp status', 'story'],
  ['whatsapp', 'WhatsApp chat', 'portrait'],
  ['facebook', 'Facebook', 'square'],
  ['instagram', 'Instagram', 'portrait'],
  ['tiktok', 'TikTok', 'story'],
  ['qr', 'Print', 'portrait'],
]
const SIZE_FOR = Object.fromEntries(POST_TO.map(([k, , f]) => [k, f]))

// Who is sharing decides what they see. A customer gets the poster and the
// buttons, nothing else: no seller tips, no tracking explanation, no notes
// about what the listing is missing. An affiliate also picks where they are
// posting (so their sales can be traced to the platform). The seller and
// ZaMarket staff see everything, including what would make the poster better.
import { shareAudience } from '../lib/shareAudience'
export { shareAudience }

export default function ShareProduct({
  product, store = null, settings = {}, link,
  label = 'Share this', className = 'btn', audience: forced = null, children = null,
}) {
  const toast = useToast()
  const auth = useAuth() || {}
  const audience = forced || shareAudience(auth.role)
  const isCustomer = audience === 'customer'
  const isSeller = audience === 'seller'
  const isVehicle = product?.offering_type === 'vehicle'
  const [open, setOpen] = useState(false)
  const [design, setDesign] = useState(null)
  const [sizeOverride, setFormat] = useState(null)
  const [postTo, setPostTo] = useState(isCustomer ? 'share' : 'status')
  const [selectedPhoto, setSelectedPhoto] = useState(null)
  const [img, setImg] = useState(null)
  const [blob, setBlob] = useState(null)
  const [busy, setBusy] = useState(false)
  const url = useRef(null)

  const format = sizeOverride || SIZE_FOR[postTo] || 'portrait'
  const recommended = recommendedDesign(product, store)
  const chosen = PRODUCT_DESIGNS[design || recommended] ? (design || recommended) : 'hero'

  const shots = shotsOf(product, 40)
  const points = sellingPoints(product, 4)
  const saving = savingOf(product)
  // Everything the viewer receives — the QR on the poster, the link in the
  // caption, the copied link — carries the same tag.
  const shareLink = tagLink(link, postTo)
  const caption = productCaption({ product, store, settings, link: shareLink })

  // Read through a ref so a parent re-render does not redraw the poster for
  // no reason — rendering one is not free on a phone.
  const inputs = useRef({ product, store, settings, link: shareLink })
  inputs.current = { product, store, settings, link: shareLink }

  useEffect(() => {
    if (!open) return
    let alive = true
    setBusy(true)
    renderProductPoster({ ...inputs.current, design: chosen, format, selectedPhoto })
      .then((b) => {
        if (!alive) return
        if (url.current) URL.revokeObjectURL(url.current)
        url.current = URL.createObjectURL(b)
        setBlob(b); setImg(url.current)
      })
      .catch(() => { if (alive) toast('Could not make the poster', true) })
      .finally(() => { if (alive) setBusy(false) })
    return () => { alive = false }
  }, [open, chosen, format, postTo, selectedPhoto, product?.id, toast])

  useEffect(() => () => { if (url.current) URL.revokeObjectURL(url.current) }, [])

  const slug = String(product?.name || 'product').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const filename = `${slug || 'product'}-${format}.jpg`
  const canShareFiles = typeof navigator !== 'undefined' && typeof File !== 'undefined' && navigator.canShare?.({ files: [new File([], 'poster.jpg', { type: 'image/jpeg' })] })

  const share = async () => {
    if (!blob) return
    if (product?.id) track('share', { product: product.id })
    try {
      const how = await sharePicture(blob, { caption, filename })
      if (how === 'downloaded') {
        try { await navigator.clipboard.writeText(caption); toast('Poster downloaded and caption copied. Paste the caption when posting.') }
        catch { toast('Poster downloaded. Use Copy caption before posting.') }
      }
    } catch (error) { if (error?.name !== 'AbortError') toast('Sharing failed. Try downloading the poster.', true) }
  }
  const download = () => {
    if (!blob) return
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = filename
    document.body.appendChild(a); a.click(); a.remove()
    setTimeout(() => URL.revokeObjectURL(a.href), 2000)
    toast('Poster saved to your downloads')
  }
  const copyCaption = async () => {
    try { await navigator.clipboard.writeText(caption); toast('Caption copied') }
    catch { toast('Could not copy', true) }
  }
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(shareLink || ''); toast('Link copied') }
    catch { toast('Could not copy', true) }
  }

  // Which designs this product can actually fill. A design that would draw an
  // empty frame is shown as unavailable, with the reason, instead of silently
  // producing something worse.
  const why = {
    gallery: shots.length < 2 ? 'needs more than one photo' : '',
    detail: !points.length ? 'needs a description or benefit lines' : '',
    hero: !shots.length ? 'needs a photo' : '',
    statement: !shots.length ? 'needs a photo' : '',
    editorial: '',
  }

  const thin = []
  if (!shots.length) thin.push('no photo')
  if (!points.length) thin.push('no description')
  if (!store?.logo_url) thin.push('no shop logo')

  // Only the designs this product can actually fill are offered.
  const designs = Object.values(PRODUCT_DESIGNS).filter((d) => !why[d.key])

  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>{children}{label}</button>
      {open && (
        <Modal wide={940} title={isVehicle ? 'Share this vehicle' : 'Share this product'} onClose={() => setOpen(false)}>
          <div className="sp">
            <div className={`sp-poster sp-${format}`}>
              {busy || !img
                ? <div className="ss-wait"><span /><p className="small muted">Designing the poster…</p></div>
                : <img src={img} alt={`Poster for ${product?.name || 'this product'}`} />}
            </div>

            <div className="sp-side">
              {!isCustomer && <div className="sp-group">
                <span className="sp-label">Where are you posting it?</span>
                <div className="ss-chips">
                  {POST_TO.map(([key, text]) => (
                    <button key={key} type="button" className={`ss-chip ${postTo === key ? 'on' : ''}`}
                      onClick={() => { setPostTo(key); setFormat(null) }}>{text}</button>
                  ))}
                </div>
              </div>}

              {designs.length > 1 && <div className="sp-group">
                <span className="sp-label">Design</span>
                <div className="ss-chips">
                  {designs.map((d) => (
                    <button key={d.key} type="button" className={`ss-chip ${chosen === d.key ? 'on' : ''}`}
                      title={d.note} onClick={() => setDesign(d.key)}>{d.label}</button>
                  ))}
                </div>
              </div>}

              <ProductPhotoPicker images={product?.images} selected={selectedPhoto} onSelect={setSelectedPhoto} />

              {isSeller && thin.length > 0 && (
                <p className="sp-thin small">Add {thin.map((x) => x.replace(/^no /, 'a ')).join(' and ')} on the product for a better poster.</p>
              )}

              <div className="sp-actions">
                <button className="btn primary" onClick={share} disabled={!blob}>{canShareFiles ? 'Share poster' : 'Download poster'}</button>
                <button className="btn" onClick={copyLink}>Copy link</button>
              </div>
              {!canShareFiles && !isCustomer && <p className="tiny muted">On a computer the poster downloads and the caption is copied, ready to paste.</p>}

              <details className="sp-more">
                <summary className="small">More options</summary>
                <div className="sp-group">
                  <span className="sp-label">Size</span>
                  <div className="ss-chips">
                    {Object.values(PRODUCT_FORMATS).map((f) => (
                      <button key={f.key} type="button" className={`ss-chip ${format === f.key ? 'on' : ''}`}
                        onClick={() => setFormat(f.key)}>{f.label}</button>
                    ))}
                  </div>
                </div>
                <div className="sp-actions">
                  {canShareFiles && <button className="btn ghost sm" onClick={download} disabled={!blob}>Download poster</button>}
                  {!isCustomer && <button className="btn ghost sm" onClick={copyCaption}>Copy caption</button>}
                </div>
                {!isCustomer && <div className="share-box small">{caption}</div>}
                {isSeller && <p className="tiny muted">
                  The link and QR code note only where the poster was posted, so you can see which platform brings orders.
                  Everything on the poster comes from the product itself{saving ? '; the crossed-out price is the normal price you entered' : ''}.
                </p>}
              </details>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}
