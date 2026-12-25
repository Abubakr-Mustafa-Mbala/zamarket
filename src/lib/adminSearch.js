// Pages and tools for the workspace search box, and the record kinds the
// database search (admin_search) returns, in the order they are shown.
const MARKETING = [
  ['', 'Marketing overview', 'marketing growth home all tools'],
  ['day', 'My day', 'my day checklist daily tasks routine report'],
  ['growth', 'Growth plan', 'growth plan goals'],
  ['today', 'Today’s tasks', 'tasks to do today follow up'],
  ['calls', 'Today’s calls', 'calls call list phone businesses ring'],
  ['car-posts', 'Car posts', 'car posts vehicles facebook marketplace'],
  ['questions', 'Questions', 'questions shoppers ask answer'],
  ['sales', 'Sales', 'sales orders numbers results'],
  ['partners', 'Affiliates & sellers', 'affiliates sellers partners vendors resellers contacts'],
  ['role', 'Your role and pay', 'role pay salary agreement shares commission'],
  ['leads', 'Leads', 'leads prospects contacts follow up interested people applications checkout'],
  ['briefing', 'Results by engine', 'report results revenue attribution earnings roi cost per sale which engine conversions goal machine'],
  ['inquiries', 'Inquiries', 'inquiries enquiries leads per day whatsapp taps google ads facebook ads cost per inquiry who to call instagram posts reach views'],
  ['seo-engine', 'SEO and backlinks', 'seo google search console keywords landing pages backlinks links sitemap indexing organic ranking audit'],
  ['abm', 'Business accounts (ABM)', 'abm account based marketing businesses offices companies icp ideal customer profile lunch offices outreach b2b decision makers'],
  ['discovery', 'Lead discovery (find buyers)', 'lead generation discovery machine find buyers campaigns prospecting opportunities search posts facebook paste csv'],
  ['wanted', 'Buyer requests (Find my car)', 'find my car find my product wanted buyer requests demand sourcing matches looking for'],
  ['coupons', 'Coupons', 'coupon discount code promo voucher', true],
  ['blog', 'Blog (Journal)', 'blog journal article write post seo'],
  ['giveaways', 'Giveaways', 'giveaway prize draw competition spin wheel'],
  ['campaigns', 'Campaigns', 'campaign ads facebook tracking link'],
  ['launch', 'Campaign launchpad', 'launch campaign ad'],
  ['content', 'Content', 'content posts what to post instagram tiktok facebook social media'],
  ['magnets', 'Lead magnets', 'lead magnet free offer guide checklist'],
  ['referrals', 'Referrals', 'referral invite friends', true],
  ['requests', 'Vendor requests', 'seller requests marketing help'],
  ['spend', 'Ad spend', 'ad spend money ads budget cost', true],
  ['funnels', 'Funnels', 'funnel conversion journey'],
  ['front-page', 'Front page', 'front page home page products first pick'],
  ['featured', 'Homepage hero', 'hero banner homepage top'],
  ['proof', 'Proof library', 'proof testimonials screenshots trust'],
  ['creatives', 'Creative record', 'creative adverts designs record'],
  ['seo', 'Search (SEO)', 'seo google search ranking sitemap'],
  ['coverage', 'Product coverage', 'coverage products missing photos'],
  ['start', 'Start here', 'start guide how to'],
].map(([s, label, words, money]) => ({ to: `/admin/marketing${s ? `/${s}` : ''}`, label, words, where: 'Marketing', money: !!money }))

const EXTRA_WORDS = {
  '/admin': 'today home dashboard office',
  '/admin/orders': 'orders sales buy customer order receipt',
  '/admin/deals': 'enquiries car buyers deals vehicle viewing',
  '/admin/products': 'products items list add edit price photos',
  '/admin/vehicles': 'vehicles cars motors listing',
  '/admin/traffic': 'visitors traffic analytics views funnel stats',
  '/admin/videos': 'video maker reels tiktok voice',
  '/admin/posters': 'poster maker affiliates academy picture flyer',
  '/admin/lunch': 'lunch plans meals weekly menu cook deliveries',
  '/admin/studio': 'creative studio posters design flyer',
  '/admin/customers': 'customers buyers people',
  '/admin/deliveries': 'deliveries delivery rider trips',
  '/admin/find-customers': 'find customers prospects outreach',
  '/admin/offers': 'offers deals bundles upsell',
  '/admin/resellers': 'affiliates resellers approve applications commission',
  '/admin/affiliate-recruiting': 'affiliate recruitment recruit flyer',
  '/admin/vendors': 'vendors sellers shops approve',
  '/admin/reviews': 'reviews ratings',
  '/admin/earnings': 'earnings profit income',
  '/admin/money-check': 'check the money cash balance',
  '/admin/finance': 'finance payouts owed money vendors pay all commissions settlements manager salary',
  '/admin/delivery-fund': 'delivery fund fuel trips',
  '/admin/settings': 'settings whatsapp email alerts fees commission delivery fee company details',
  '/admin/team': 'team staff users',
  '/admin/recovery': 'account recovery login',
  '/admin/inventory': 'inventory stock',
  '/admin/add-stock': 'bought goods stock purchase',
  '/admin/item-requests': 'item requests stock requests',
  '/admin/purchases': 'purchases bought suppliers',
  '/admin/suppliers': 'suppliers',
  '/admin/reports': 'reports',
  '/admin/audit': 'audit log history who changed',
}

export const RECORD_KINDS = {
  product: 'Products',
  car: 'Cars',
  order: 'Orders',
  customer: 'Customers',
  affiliate: 'Affiliates',
  seller: 'Sellers',
  lead: 'Leads',
  business: 'Businesses',
  request: 'Buyer requests',
}

// Every page the person can open (their menu), every marketing tool, and the
// marketing sections; matched on all the words typed. Money tools are left
// out for anyone whose menu has no money pages.
export function searchPages(text, nav = [], tools = [], limit = 5) {
  const words = String(text || '').toLowerCase().trim().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const money = nav.some((n) => n.to === '/admin/finance')
  const seen = new Set()
  const all = [
    ...nav.filter((n) => n.to).map((n) => ({ to: n.to, label: n.label, words: EXTRA_WORDS[n.to] || '', where: '' })),
    ...MARKETING.filter((m) => money || !m.money),
    ...tools.filter((t) => t.to && (money || !t.money)).map((t) => ({ to: t.to, label: t.name, words: t.desc || '', where: 'Marketing' })),
  ].filter((x) => { if (seen.has(x.to)) return false; seen.add(x.to); return true })
  return all.map((x) => {
    const label = x.label.toLowerCase()
    const hay = `${label} ${x.words}`.toLowerCase()
    if (!words.every((w) => hay.includes(w))) return null
    return { ...x, score: label.startsWith(words[0]) ? 0 : label.includes(words[0]) ? 1 : 2 }
  }).filter(Boolean).sort((a, b) => a.score - b.score).slice(0, limit)
}
