import { supabase } from './supabase'
import { uploadBlob } from './photos'

// Covering another dealer's plate or phone number on a listing's own photos.
// The original photo is never deleted: media_assets remembers which one each
// clean photo came from, so it can always be put back.

export const swapPhoto = (images, from, to) => images.map((x) => (x === from ? to : x))

// Full size, unlike the photos used on posters.
export function openPhoto(url) {
  return new Promise((ok, no) => {
    const i = new Image(); i.crossOrigin = 'anonymous'
    i.onload = () => { const k = Math.min(1, 2400 / Math.max(i.naturalWidth, i.naturalHeight)); const c = document.createElement('canvas'); c.width = Math.round(i.naturalWidth * k); c.height = Math.round(i.naturalHeight * k); c.getContext('2d', { willReadFrequently: true }).drawImage(i, 0, 0, c.width, c.height); ok(c) }
    i.onerror = () => no(new Error('A photo did not load. Check the internet and try again.')); i.src = url
  })
}
export const toJpeg = (c) => new Promise((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('The photo could not be saved. Try again.'))), 'image/jpeg', 0.9))

// The clean photos made for a listing: { clean address: original address }.
export async function cleanedPhotos(productId) {
  const { data, error } = await supabase.from('media_assets').select('url,original_url').eq('product_id', productId).contains('quality', { covered: true })
  if (error) throw error
  return Object.fromEntries((data || []).filter((x) => x.original_url).map((x) => [x.url, x.original_url]))
}

// Always works from the photos on the listing right now, so a photo added or
// moved in the meantime is not lost.
async function swapOnListing(productId, swaps) {
  const { data, error } = await supabase.from('products').select('images').eq('id', productId).single()
  if (error) throw error
  const was = data.images || []; const next = swaps.reduce((l, [a, b]) => swapPhoto(l, a, b), was)
  if (next.every((x, i) => x === was[i])) throw new Error('These photos are no longer on the listing. Open the car again.')
  const r = await supabase.from('products').update({ images: next }).eq('id', productId).select('images').single()
  if (r.error) throw r.error
  return r.data.images
}
export async function putClean(productId, list, onStep) {
  const known = await cleanedPhotos(productId); const swaps = []
  for (const [n, x] of list.entries()) {
    onStep?.(`Saving ${n + 1} of ${list.length}…`)
    const url = await uploadBlob(x.blob, { wait: true })
    // Remembered before the listing changes: no clean photo without its original.
    const { error } = await supabase.from('media_assets').insert({ url, original_url: known[x.src] || x.src, kind: 'product', product_id: productId, quality: { covered: true } })
    if (error) throw error
    swaps.push([x.src, url])
  }
  return swapOnListing(productId, swaps)
}
export const putBack = (productId, clean, original) => swapOnListing(productId, [[clean, original]])
