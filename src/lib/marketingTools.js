// Sellers asking ZaMarket to run ads for them: switched off for now.
// Turn back on by setting this to true.
export const AD_REQUESTS_ON = false

// Every marketing tool, grouped into six desks named by the job, each tool in
// exactly one place (no tool appears twice). One list feeds the
// Marketing & Growth Centre (workspace cards, the tools panel, search, quick
// access) and each tool's page header, so a tool added here shows up in all
// of them. `to` is always an existing page: nothing here is a second copy.

export const WORKSPACES = [
  {
    key: 'respond', name: 'Answer & follow up', tone: 'purple', icon: 'users',
    blurb: 'People who already asked. Reply fast, follow up, close.',
    tools: [
      { key: 'calls', name: 'Today’s calls', to: '/admin/marketing/calls', icon: 'users', desc: 'Businesses the machine found, best first: tap to call, one tap to record what happened.' },
      { key: 'inquiries', name: 'Inquiries', to: '/admin/marketing/inquiries', icon: 'chart', desc: 'Who asked today and where they came from, and who to call or message now.' },
      { key: 'today', name: 'Today’s tasks', to: '/admin/marketing/today', icon: 'calendar', desc: 'Your checklist for today: follow-ups, offices to visit, outreach.' },
      { key: 'leads', name: 'Leads', to: '/admin/marketing/leads', icon: 'userPlus', desc: 'Everyone who showed interest, with the next step and its date.' },
      { key: 'wanted', name: 'Buyer requests', to: '/admin/marketing/wanted', icon: 'search', desc: 'Find my car and Find my product: what buyers want and what matches.' },
    ],
  },
  {
    key: 'find', name: 'Find customers', tone: 'blue', icon: 'target',
    blurb: 'Plan a campaign, then find the businesses and people to approach.',
    tools: [
      { key: 'campaign-control', name: 'Acquisition plans', to: '/admin/marketing/campaign-control', icon: 'layers', desc: 'Set the offer, target and deadline; approve the work; see what paid.' },
      { key: 'abm', name: 'Business accounts', to: '/admin/marketing/abm', icon: 'handshake', desc: 'Offices and businesses worth winning: found, researched, scored, messages to approve.' },
      { key: 'finder', name: 'Customer Finder', to: '/admin/find-customers', icon: 'target', desc: 'Offices, people you know, referrals and seller reports.' },
      { key: 'discovery', name: 'Lead discovery', to: '/admin/marketing/discovery', icon: 'search', desc: 'Buyer-finding campaigns, pasted posts and what they found.' },
      { key: 'magnets', name: 'Lead magnets', to: '/admin/marketing/magnets', icon: 'magnet', desc: 'Free guides and vouchers that turn visitors into leads.' },
    ],
  },
  {
    key: 'create', name: 'Create & promote', tone: 'pink', icon: 'megaphone',
    blurb: 'Make the videos, posters and posts, and track every link.',
    tools: [
      { key: 'questions', name: 'Questions', to: '/admin/marketing/questions', icon: 'chat', desc: 'What people asked from the site: answer, send it to them, publish the useful ones.' },
      { key: 'car-posts', name: 'Car posts', to: '/admin/marketing/car-posts', icon: 'megaphone', desc: 'Each car ready for the Facebook car groups and Marketplace, with a tagged link.' },
      { key: 'videos', name: 'Video maker', to: '/admin/videos', icon: 'video', desc: 'MP4 videos for cars, products, lunch and the marketplace.' },
      { key: 'studio', name: 'Creative studio', to: '/admin/studio', icon: 'image', desc: 'Product posters and adverts in every size.' },
      { key: 'content', name: 'Content plan', to: '/admin/marketing/content', icon: 'file', desc: 'What to post, what was posted, where, and what it brought in.' },
      { key: 'launch', name: 'Campaign launchpad', to: '/admin/marketing/launch', icon: 'rocket', desc: 'Turn a product or article into a tracked, ready-to-share campaign.' },
      { key: 'campaigns', name: 'Campaign links', to: '/admin/marketing/campaigns', icon: 'link', desc: 'Every ad, post and message with a short link, so results are counted.' },
      { key: 'blog', name: 'Blog & guides', to: '/admin/marketing/blog', icon: 'book', desc: 'Buying guides that answer what people search for.' },
      { key: 'creatives', name: 'Creative record', to: '/admin/marketing/creatives', icon: 'archive', desc: 'Every advert made, and which styles get shared.' },
    ],
  },
  {
    key: 'offers', name: 'Shop window & offers', tone: 'amber', icon: 'gift',
    blurb: 'What shoppers see first, and the reasons to buy now.',
    tools: [
      { key: 'front-page', name: 'Front page', to: '/admin/marketing/front-page', icon: 'layout', desc: 'Pick the products a shopper sees first.' },
      { key: 'featured', name: 'Homepage hero', to: '/admin/marketing/featured', icon: 'star', desc: 'The top of the homepage today, and what it brought.' },
      { key: 'giveaways', name: 'Giveaways', to: '/admin/marketing/giveaways', icon: 'trophy', desc: 'Free-to-enter prize draws, winners picked by the system.' },
      { key: 'proof', name: 'Proof library', to: '/admin/marketing/proof', icon: 'shield', desc: 'Real customer words and photos, ready to post.' },
      { key: 'coupons', name: 'Coupons', to: '/admin/marketing/coupons', icon: 'tag', desc: 'Discount codes, and who pays for each one.', money: true },
    ],
  },
  {
    key: 'team', name: 'Affiliates & sellers', tone: 'green', icon: 'handshake',
    blurb: 'Bring in affiliates and sellers, and help them sell.',
    tools: [
      { key: 'partners', name: 'Affiliates & sellers', to: '/admin/marketing/partners', icon: 'users', desc: 'Approve applications and see what each affiliate is selling.' },
      { key: 'recruiting', name: 'Affiliate recruiting', to: '/admin/affiliate-recruiting', icon: 'userPlus', desc: 'Bring in new affiliates.' },
      { key: 'coverage', name: 'Product coverage', to: '/admin/marketing/coverage', icon: 'box', desc: 'Which products affiliates are ignoring, and how to fix it.' },
      ...(AD_REQUESTS_ON ? [{ key: 'requests', name: 'Seller ad requests', to: '/admin/marketing/requests', icon: 'store', desc: 'Sellers asking ZaMarket to advertise for them.' }] : []),
      { key: 'referrals', name: 'Referrals', to: '/admin/marketing/referrals', icon: 'share', desc: 'Customers inviting friends, and their rewards.', money: true },
    ],
  },
  {
    key: 'track', name: 'Results', tone: 'violet', icon: 'chart',
    blurb: 'What worked: sales, where they came from, and search.',
    tools: [
      { key: 'briefing', name: 'Results by engine', to: '/admin/marketing/briefing', icon: 'chart', desc: 'Which engine brought each sale, and the automatic jobs.' },
      { key: 'sales', name: 'Sales', to: '/admin/marketing/sales', icon: 'cart', desc: 'Orders and sales by day, channel and product.' },
      { key: 'overview', name: 'Marketing performance', to: '/admin/marketing/overview', icon: 'gauge', desc: 'Leads, customers won and sales from marketing.' },
      { key: 'growth', name: 'Where orders come from', to: '/admin/marketing/growth', icon: 'trend', desc: 'Orders by source, and products people open but never buy.' },
      { key: 'funnels', name: 'Funnels', to: '/admin/marketing/funnels', icon: 'funnel', desc: 'From first look to buying again, with the weakest step marked.' },
      { key: 'seo-engine', name: 'SEO & backlinks', to: '/admin/marketing/seo-engine', icon: 'google', desc: 'Search Console, keywords, landing pages, page checks and backlinks.' },
      { key: 'seo', name: 'Page SEO checklist', to: '/admin/marketing/seo', icon: 'google', desc: 'What each page still needs to be found on Google.' },
      { key: 'traffic', name: 'Visitors & traffic', to: '/admin/traffic', icon: 'eye', desc: 'Who visits, where from and what they look at.' },
      { key: 'spend', name: 'Ad spend', to: '/admin/marketing/spend', icon: 'coins', desc: 'What each channel costs and what it returns.', money: true },
    ],
  },
]

// Help, outside the six desks.
export const HELP = [
  { key: 'start', name: 'Marketing guide', to: '/admin/marketing/start', icon: 'book', desc: 'Which tool to use for what, in order, and what every number means.' },
  { key: 'day', name: 'My day', to: '/admin/marketing/day', icon: 'book', desc: 'The Marketing Manager’s checklist for the day, top to bottom, with the day report to Abubakr.' },
  { key: 'role', name: 'Marketing manager role', to: '/admin/marketing/role', icon: 'book', desc: 'The manager’s daily and weekly routine, what needs the founder, and how we work.' },
]

export const GUIDE = HELP[0]

export const QUICK = ['inquiries', 'videos', 'studio', 'abm', 'partners', 'sales']

export const ALL_TOOLS = [...WORKSPACES.flatMap((w) => w.tools.map((t) => ({ ...t, workspace: w.key, tone: w.tone }))), ...HELP.map((t) => ({ ...t, workspace: 'guide', tone: 'violet' }))]
export const toolByKey = (k) => ALL_TOOLS.find((t) => t.key === k)

// The workspace a marketing section belongs to (for the header of a tool page).
export function workspaceOfSection(section) {
  const path = `/admin/marketing/${section}`
  for (const w of WORKSPACES) { const t = w.tools.find((x) => x.to === path); if (t) return { workspace: w, tool: t } }
  const help = HELP.find((t) => t.to === path)
  if (help) return { workspace: null, tool: help }
  return null
}

export function searchTools(text) {
  const q = String(text || '').trim().toLowerCase()
  if (!q) return []
  const words = q.split(/\s+/)
  return ALL_TOOLS.filter((t) => { const hay = `${t.name} ${t.desc} ${(WORKSPACES.find((w) => w.key === t.workspace) || {}).name || ''}`.toLowerCase(); return words.every((w) => hay.includes(w)) })
}
