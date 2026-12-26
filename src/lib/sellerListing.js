// The easy "Add a product" for sellers: what each step needs, and the row that
// is saved. The full form (ProductEditor) stays for the unusual cases.
export const STEPS = ['Photos', 'What is it', 'Price', 'How many', 'Check and send']
export const CONDITIONS = ['New', 'Used, like new', 'Used, good', 'Used, with marks']
export const isServiceDept = (name) => /service/i.test(name || '')
const noCondition = (name) => /service|food|cake|meal/i.test(name || '')
export const asksCondition = (dept) => !!dept && !noCondition(dept)

const COND = /^Condition: ([^\n]+?)\.\s*/
export const blankListing = () => ({ id: null, name: '', category: '', condition: '', about: '', images: [], take: '', have: 'now', count: '1', days: '2', where: 'at_seller', sizes: '', colours: '', otherOptions: [] })

// Only plain items can be opened in the easy steps; the rest open the full form.
export const isEasy = (p) => !['vehicle', 'course', 'class', 'event', 'deal'].includes(p.offering_type) && ['in_stock', 'made_to_order', 'service', null, undefined, ''].includes(p.fulfilment)

export function fromProduct(p, { copy = false } = {}) {
  const text = p.description || ''
  const m = text.match(COND)
  const known = m && CONDITIONS.includes(m[1])
  const opts = Array.isArray(p.options) ? p.options : []
  const pick = (re) => (opts.find((o) => re.test(o.name))?.choices || []).join(', ')
  const isSize = /^sizes?$/i; const isColour = /^colou?rs?$/i
  return {
    ...blankListing(),
    id: copy ? null : p.id, name: p.name || '', category: p.category || '',
    condition: known ? m[1] : '', about: known ? text.replace(COND, '') : text,
    images: copy ? [] : [...(p.images || [])], take: p.vendor_price != null ? String(Number(p.vendor_price)) : '',
    have: p.fulfilment === 'made_to_order' ? 'order' : !p.tracks_stock && !copy && p.id && p.status !== 'draft' ? 'always' : 'now',
    count: p.tracks_stock && !copy ? String(p.stock_available ?? 1) : '1', days: String(p.lead_time_days || 2), where: p.service_location || 'at_seller',
    sizes: pick(isSize), colours: pick(isColour), otherOptions: opts.filter((o) => !isSize.test(o.name) && !isColour.test(o.name)),
  }
}

const whole = (v) => /^\d+$/.test(String(v ?? '').trim())
// What is still missing on a step, in plain words; null when it is ready.
export function missing(step, f) {
  if (step === 0) return f.images.length ? null : 'Add at least one photo of the item.'
  if (step === 1) {
    if (f.name.trim().length < 3) return 'Write what the item is.'
    if (!f.category) return 'Tap where it belongs.'
    return f.about.trim().length < 10 ? 'Write a few words about it.' : null
  }
  if (step === 2) return Number(f.take) > 0 ? null : 'Type the money you want to receive.'
  if (step === 3) {
    if (isServiceDept(f.category)) return null
    if (f.have === 'now') return whole(f.count) && Number(f.count) > 0 ? null : 'Type how many you have, like 5.'
    if (f.have === 'order') return whole(f.days) && Number(f.days) > 0 ? null : 'Type how many days you need, like 2.'
  }
  return null
}
export const firstMissing = (f) => { for (let i = 0; i < 4; i += 1) if (missing(i, f)) return i; return -1 }

const list = (t) => [...new Set(String(t || '').split(/[,\n]/).map((s) => s.trim()).filter(Boolean))]
export function toRow(f) {
  const service = isServiceDept(f.category)
  const order = !service && f.have === 'order'
  const sizes = list(f.sizes); const colours = list(f.colours)
  const cond = asksCondition(f.category) && f.condition ? `Condition: ${f.condition}.\n` : ''
  return {
    name: f.name.trim(), category: f.category || null, description: `${cond}${f.about.trim()}`.trim() || null, images: f.images,
    vendor_price: Number(f.take) > 0 ? Number(f.take) : null,
    fulfilment: service ? 'service' : order ? 'made_to_order' : 'in_stock',
    lead_time_days: order ? Math.max(1, parseInt(f.days, 10) || 1) : 0,
    service_location: service ? f.where : null,
    options: [...(sizes.length ? [{ name: 'Size', choices: sizes }] : []), ...(colours.length ? [{ name: 'Colour', choices: colours }] : []), ...f.otherOptions],
  }
}
// How the count is set after saving: null means there is nothing to count.
export const stockCall = (f) => isServiceDept(f.category) || f.have === 'order' ? null : f.have === 'always' ? { p_count: 0, p_track: false } : { p_count: Number(f.count), p_track: true }

const key = (vendor) => `zm-listing-${vendor}`
export function keepDraft(vendor, f, step) { try { localStorage.setItem(key(vendor), JSON.stringify({ f, step })) } catch { /* no storage: nothing to keep */ } }
export function dropDraft(vendor) { try { localStorage.removeItem(key(vendor)) } catch { /* nothing kept */ } }
export function keptDraft(vendor) {
  try {
    const d = JSON.parse(localStorage.getItem(key(vendor)) || 'null')
    return d?.f && (d.f.name || d.f.images?.length) ? { f: { ...blankListing(), ...d.f }, step: Math.min(4, Math.max(0, Number(d.step) || 0)) } : null
  } catch { return null }
}
