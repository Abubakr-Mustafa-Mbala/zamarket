// Inquiries: the one number the acquisition machine is judged on.
// Pure helpers (no React, no Supabase) so they can be tested in Node.

export const INQ_LABEL = {
  googleads: 'Google ads', metaads: 'Facebook/Instagram ads', search: 'Google search (free)', facebook: 'Facebook (free posts)',
  instagram: 'Instagram (free posts)', tiktok: 'TikTok', whatsapp: 'WhatsApp chats', status: 'WhatsApp status', qr: 'QR codes',
  flyer: 'Flyers', email: 'Email', sms: 'SMS', x: 'X', linkedin: 'LinkedIn', other: 'Somewhere else',
  direct: 'Came straight to the site', marketplace: 'Came straight to the site', reseller: 'Affiliates', referral: 'Referrals',
}
export const inqLabel = (c) => INQ_LABEL[c] || String(c || 'other').replace(/_/g, ' ')
export const PAID = new Set(['googleads', 'metaads'])

// What still needs doing before ads can be judged on inquiries, in order.
export function setupSteps(r) {
  const t = r?.tracking || {}
  const s = r?.social || {}
  const metaOn = s.state === 'ready'
  const googleSpend = (r?.channels || []).some((c) => c.channel === 'googleads' && Number(c.spend) > 0)
  return [
    { key: 'analytics', done: !!t.analytics, title: 'Google Analytics on the site', how: 'Settings → Google Analytics measurement ID (G-…). Then in Analytics mark generate_lead as a key event, link Analytics to Google Ads and import it, so Google Ads counts inquiries, not clicks.', link: '/admin/setup' },
    { key: 'pixel', done: !!t.pixel, title: 'Meta Pixel on the site', how: 'Settings → Meta Pixel ID. Facebook then learns who taps WhatsApp or asks for a car, and shows ads to people like them.', link: '/admin/setup' },
    { key: 'meta', done: metaOn, title: 'Facebook Page and Instagram connected', how: 'Add META_ACCESS_TOKEN (and META_AD_ACCOUNT_ID once ads run) on Netlify: a system-user token from Meta Business Settings. Posts, reach and Meta ad spend then arrive here every 6 hours.' },
    { key: 'rate', done: !!t.usd_rate, title: 'US$ to kwacha rate', how: 'Briefing and results → Results → Kwacha per US$, so dollar ad spend is shown in kwacha.', link: '/admin/marketing/briefing' },
    { key: 'google', done: googleSpend, title: 'Google Ads spend logged', how: 'Once Google ads run, log the spend below (a weekly total is fine) so the cost per inquiry is real.' },
  ]
}

// Cost per inquiry, honestly: only when both numbers exist.
export function perInquiry(spend, inquiries) {
  const s = Number(spend); const n = Number(inquiries)
  return s > 0 && n > 0 ? Math.round((s / n) * 100) / 100 : null
}

// The day's bar heights (0–100) against the busiest day or the goal, whichever is higher.
export function barHeights(daily, goal) {
  const top = Math.max(Number(goal) || 0, ...(daily || []).map((d) => Number(d.total) || 0), 1)
  return (daily || []).map((d) => Math.round(((Number(d.total) || 0) / top) * 100))
}
