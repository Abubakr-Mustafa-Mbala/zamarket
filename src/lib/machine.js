// Shared bits of the acquisition machine's screens.
export const ENGINE = { discovery: 'Lead discovery', abm: 'Business accounts (ABM)', find: 'Find my car / product', seo: 'Search (SEO and landing pages)', backlink: 'Backlinks' }

export function costPerPaid(costUsd, paid) {
  const c = Number(costUsd || 0); const p = Number(paid || 0)
  return p > 0 ? c / p : null
}
