// Shared bits of the acquisition machine's screens.
export const ENGINE = { discovery: 'Lead discovery', abm: 'Business accounts (ABM)', find: 'Find my car / product', seo: 'Search (SEO and landing pages)', backlink: 'Backlinks' }

export function costPerPaid(costUsd, paid) {
  const c = Number(costUsd || 0); const p = Number(paid || 0)
  return p > 0 ? c / p : null
}

// What a run's record says happened (from the server, one word each).
export const OUTCOME = {
  ok: 'Found something', partial: 'Answer cut off: complete results kept', no_search_results: 'The search returned no pages', no_candidates: 'Pages came back, but nobody in them was asking to buy',
  all_rejected: 'Candidates found, none passed the checks', timeout: 'Timed out', provider_error: 'Provider error', cut_off: 'AI answer cut off before any result', empty_answer: 'AI returned no answer',
  refused: 'AI declined', parse_failed: 'AI answer in the wrong format', site_unreachable: 'Website did not load',
}
export const RUN_LABEL = { csv: 'CSV import', paste: 'Pasted post', osm: 'ABM: finding businesses (OpenStreetMap)', abm_web: 'ABM: finding businesses (web search)', abm_people: 'ABM: naming decision-makers', company_site: 'ABM: reading company websites', manual_business: 'ABM: business added by hand', backlink_search: 'Backlinks: finding sites', web_search: 'Web search' }
// One line on what a run did: searches, pages returned, candidates, kept, tokens, model.
export function diagLine(d) {
  if (!d || typeof d !== 'object') return ''
  const bits = []
  if (d.searches != null) bits.push(`${d.searches} search${d.searches === 1 ? '' : 'es'}${d.max_searches ? ` (max ${d.max_searches})` : ''}`)
  if (d.sources != null) bits.push(`${d.sources} pages returned`)
  if (d.candidates != null) bits.push(`${d.candidates} candidates`)
  if (d.kept != null) bits.push(`${d.kept} kept`)
  if (d.input_tokens) bits.push(`${Math.round(d.input_tokens / 100) / 10}k tokens in, ${Math.round((d.output_tokens || 0) / 100) / 10}k out${d.reasoning_tokens ? ` (${Math.round(d.reasoning_tokens / 100) / 10}k thinking)` : ''}`)
  if (d.model) bits.push(d.model)
  if (Array.isArray(d.tried)) bits.push(`servers: ${d.tried.map((t) => `${t.server} ${t.status}`).join(', ')}`)
  return bits.join(' · ')
}
// "Run now" hands the search to the server's background worker; this follows the run until it is done.
export async function followRun(id, { every = 4000, max = 200000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const { supabase } = await import('./supabase')   // loaded only in the browser (keeps the rest of this file testable)
  const t0 = Date.now()
  while (Date.now() - t0 < max) {
    await sleep(every)
    const { data: rows, error } = await supabase.rpc('mk_discovery_runs', { p_id: id })
    if (error) throw new Error(error.message)
    const data = rows?.[0]
    if (data && data.status !== 'running') return data
  }
  return null
}
export const runSummary = (r) => !r ? 'Still running on the server. The result will appear in Runs.'
  : r.status === 'failed' ? `Failed: ${r.error || OUTCOME[r.outcome] || 'unknown error'}`
    : r.status === 'skipped' ? `Skipped: ${r.error}`
      : `${OUTCOME[r.outcome] || 'Done'}: kept ${r.saved || 0}, ${r.duplicates || 0} already known, ${r.rejected || 0} dropped. Cost about US$${Number(r.cost_usd || 0).toFixed(4)}.`

// One row of a business list (our own columns, or an Overpass Turbo export of
// OpenStreetMap) in the shape the ABM engine saves. Only public business
// details; the map link is kept as the source of the facts.
const KIND_WORDS = { company: 'a company office', insurance: 'an insurance office', financial: 'a financial services office', telecommunication: 'a telecoms office', it: 'an IT company', ngo: 'an NGO office', government: 'a government office', lawyer: 'a law firm', accountant: 'an accounting firm', consulting: 'a consultancy', logistics: 'a logistics company', estate_agent: 'an estate agency', diplomatic: 'an embassy or mission', association: 'an association', bank: 'a bank branch', clinic: 'a clinic', hospital: 'a hospital', university: 'a university', college: 'a college' }
export function importRow(r, area = 'Lusaka') {
  const g = (...keys) => { for (const k of keys) { const v = String(r?.[k] ?? '').trim(); if (v) return v } return '' }
  const name = g('name').slice(0, 120)
  if (name.length < 2) return null
  const tag = g('office') ? ['office', g('office')] : g('amenity') ? ['amenity', g('amenity')] : null
  const industry = g('industry') || (tag ? `${tag[0]}=${tag[1].split(';')[0].trim()}` : '')
  let website = g('website', 'contact:website', 'url')
  if (website && !/^https?:\/\//i.test(website)) website = `https://${website}`
  try { if (website) website = new URL(website).href } catch { website = '' }
  const email = g('email', 'contact:email').split(';')[0].trim()
  const type = g('@type', '::type', 'type'); const id = g('@id', '::id', 'id')
  const osmRef = /^(node|way|relation)$/.test(type) && /^\d+$/.test(id) ? `${type}/${id}` : ''
  const url = osmRef ? `https://www.openstreetmap.org/${osmRef}` : ''
  const address = g('address') || [g('addr:housenumber'), g('addr:street'), g('addr:suburb'), g('addr:city')].filter(Boolean).join(', ')
  const kindText = industry ? KIND_WORDS[industry.split('=')[1]] || industry.replace('=', ': ').replace(/_/g, ' ') : null
  const facts = url ? [
    { fact: `Mapped on OpenStreetMap as ${kindText || 'a business'}`, kind: 'kind', url },
    { fact: `On the map inside the ${area} area${address ? `, at ${address}` : ''}`, kind: 'in_area', url },
  ] : []
  return {
    name, website: website || null, phone: g('phone', 'contact:phone', 'contact:mobile').split(';')[0].trim().slice(0, 40) || null,
    email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email.slice(0, 120) : null,
    area: g('area') || area, industry: industry || null, address: address || null, osm_ref: osmRef || null, facts,
    how: osmRef ? 'imported from OpenStreetMap (Overpass Turbo)' : 'imported list',
  }
}
