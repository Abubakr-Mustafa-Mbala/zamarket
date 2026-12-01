// A content brief (built by the database from Google's data and our own
// demand) turned into instructions for the AI blog writer. The writer still
// drafts, a person still reviews, and nothing is published automatically.
export function briefInstructions(b) {
  if (!b || typeof b !== 'object') return ''
  const list = (x) => (Array.isArray(x) ? x.filter(Boolean) : [])
  const out = []
  out.push(`Target phrase: ${b.keyword || ''}`.trim())
  if (b.audience) out.push(`Audience: ${b.audience}`)
  if (b.length) out.push(`Length: ${b.length}`)
  if (list(b.outline).length) out.push(`Outline (H2s):\n${list(b.outline).map((h, i) => `${i + 1}. ${h}`).join('\n')}`)
  if (list(b.questions).length) out.push(`Answer these questions people search for:\n${list(b.questions).map((q) => `- ${q}`).join('\n')}`)
  if (list(b.secondary).length) out.push(`Related phrases to cover naturally: ${list(b.secondary).join('; ')}`)
  const links = list(b.internal_links).filter((l) => l && l.url)
  if (links.length) out.push(`Link to these ZaMarket pages:\n${links.map((l) => `- ${l.anchor || l.url}: ${l.url}`).join('\n')}`)
  const s = b.our_stock || {}
  if (Number(s.live_listings) > 0) out.push(`Our live listings today: ${s.live_listings}, from K${Number(s.lowest).toLocaleString('en-ZM')} to K${Number(s.highest).toLocaleString('en-ZM')}. Use these only as "on ZaMarket today", never as market prices.`)
  else out.push('We have no live listings for this right now: do not mention prices from ZaMarket.')
  if (b.cta) out.push(`End with: ${b.cta}`)
  if (list(b.rules).length) out.push(`Rules:\n${list(b.rules).map((r) => `- ${r}`).join('\n')}`)
  return out.join('\n\n')
}

export const briefTitle = (b, topic) => (Array.isArray(b?.title_options) && b.title_options[0]) || topic || ''
