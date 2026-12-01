// The Marketing manager's role, in one place: the in-app guide ("Your role")
// reads it, so the job description and the workspace never disagree.

export const ROLE = {
  title: 'Marketing Manager',
  purpose: 'Get more people to ask about and buy from ZaMarket every day, and keep our listings, content and partners in great shape.',
  number: 'Inquiries per day: people who tap WhatsApp or call, or send a Find my car / product request. Orders follow inquiries.',
}

export const DUTIES = [
  { title: 'Answer every inquiry the same day', body: 'Call or WhatsApp everyone in "Call or message today" and every follow-up that is due. Most sales happen on the second or third contact.', to: '/admin/marketing/inquiries', tool: 'Inquiries' },
  { title: 'Post every day', body: 'At least one post a day on Facebook, Instagram, TikTok and WhatsApp status: real products, real prices, a short video where possible. Put a tagged link in each so we know what brought people.', to: '/admin/videos', tool: 'Video maker' },
  { title: 'Keep the listings excellent', body: 'Add new products and cars with good photos and clear, honest descriptions. Fix weak listings. New listings go to the founder, who sets the commission and puts them live.', to: '/admin/products', tool: 'Products' },
  { title: 'Bring in and look after affiliates and sellers', body: 'Approve or decline applications after speaking to the person. Each week, message affiliates who have not sold yet and help them start with one product and one video.', to: '/admin/marketing/partners', tool: 'Affiliates & sellers' },
  { title: 'Prepare outreach to businesses', body: 'Check the businesses the system found, improve the message drafts, and leave them at "Message ready". The founder approves; then you send and log it.', to: '/admin/marketing/abm', tool: 'Business accounts' },
  { title: 'Grow free traffic from Google', body: 'Review suggested landing pages and content ideas, and write one helpful article a week from them.', to: '/admin/marketing/seo-engine', tool: 'SEO and backlinks' },
  { title: 'Report every Friday', body: 'Send the founder a short summary: inquiries and orders this week, the best posts, affiliates activated, what you will do next week.', to: '/admin/marketing/sales', tool: 'Sales' },
]

export const DAILY = [
  { what: 'Call or message everyone waiting', to: '/admin/marketing/inquiries', tool: 'Inquiries' },
  { what: 'Do the follow-ups due today', to: '/admin/marketing/today', tool: "Today's tasks" },
  { what: 'Make and post today\'s content (tagged link in each)', to: '/admin/videos', tool: 'Video maker' },
  { what: 'Approve or decline new applications', to: '/admin/marketing/partners', tool: 'Affiliates & sellers' },
  { what: 'Add or improve two listings', to: '/admin/products', tool: 'Products' },
]

export const WEEKLY = [
  { day: 'Monday', what: 'Plan the week\'s posts. Look at which posts got the most views and inquiries last week and make more like them.', to: '/admin/marketing/inquiries' },
  { day: 'Wednesday', what: 'Message every affiliate with no sale yet. Prepare business messages for approval.', to: '/admin/marketing/partners' },
  { day: 'Thursday', what: 'Write one article or landing page from the content ideas.', to: '/admin/marketing/seo-engine' },
  { day: 'Friday', what: 'Send the founder the weekly summary.', to: '/admin/marketing/sales' },
]

export const APPROVALS = [
  'Putting a new listing live (the founder sets its commission first)',
  'Messages to businesses (outreach)',
  'Discounts, coupons and giveaway prizes',
  'Any paid advertising and its budget',
  'Putting a partner on hold or ending a partnership',
]

export const NOT_YOURS = [
  'Budgets, ad spend and costs',
  'Commission rates, earnings and payouts',
  'Profit and margins',
  'Sellers\' bank and payout details',
  'Company settings and the team',
]

export const RULES = [
  'Never invent anything about a product, price, seller or delivery. If you are not sure, ask.',
  'Everything we sell and say must be lawful and halal.',
  'No spam: no mass messages, no buying contact lists, no unofficial WhatsApp tools.',
  'Customers\' details are private: use them only to help with what they asked for.',
  'Nothing goes to a business without the founder\'s approval.',
]

// Suggested starting targets: the founder confirms the real ones.
export const TARGETS = [
  'Every inquiry answered the same day',
  'One post a day on each platform',
  'Ten listings added or improved a week',
  'Five affiliates helped to their first sale a month',
]
