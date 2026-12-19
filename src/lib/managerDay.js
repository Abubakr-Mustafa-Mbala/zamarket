// The Marketing Manager's day, top to bottom. Each step: what to do, where
// to do it (a link or a section of the Today board), a live hint from the
// system, and a short "How?". The ids are stored in manager_days.done, so
// keep them stable once live.
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

export const DAY_STEPS = [
  {
    id: 'orders', need: (c) => c.unconfirmed > 0, part: 'Morning: answer people first', title: 'Check new orders',
    sub: 'Make sure Abubakr knows about every new order',
    info: (c) => (c.unconfirmed ? `${plural(c.unconfirmed, 'order')} not confirmed yet: call Abubakr` : c.orders ? `${plural(c.orders, 'new order')}, all confirmed` : 'No new orders right now'),
    to: '/admin#mt-orders', open: 'See orders',
    how: ['Every new order shows under New orders on this page.', 'If it says Call Abubakr, call or WhatsApp him straight away so he arranges delivery.', 'Never promise a delivery time yourself; Abubakr confirms it.'],
  },
  {
    id: 'whatsapp', part: 'Morning: answer people first', title: 'Reply to every WhatsApp message',
    sub: 'The ZaMarket WhatsApp, 096 189 0260',
    to: 'https://web.whatsapp.com', open: 'WhatsApp',
    how: ['Open the ZaMarket WhatsApp on your linked phone or laptop.', 'Answer every chat, oldest first. Be kind and short.', 'Not sure about a price or delivery? Ask Abubakr before you answer.'],
  },
  {
    id: 'facebook', part: 'Morning: answer people first', title: 'Reply to Facebook and Instagram comments and messages',
    sub: 'Messages and comments from both pages are in one inbox',
    to: 'https://business.facebook.com/latest/inbox/all', open: 'Inbox',
    how: ['Open the inbox: Facebook and Instagram messages and comments are together there.', 'Reply to every comment and message, even with a simple thank you.', 'Rude or spam comments: hide them, never argue.'],
  },
  {
    id: 'tiktok', part: 'Morning: answer people first', title: 'Reply to TikTok comments',
    sub: 'Switch to the zamarket.shop account first',
    to: (l) => l.tiktok || 'https://www.tiktok.com/@zamarket.shop', open: 'TikTok',
    how: ['In your TikTok app, tap the name at the top and switch to zamarket.shop.', 'Reply to each comment and pin the best question under the video.', 'If someone asks about a product, reply with its name so they can find it on zamarket.shop.'],
  },
  {
    id: 'questions', need: (c) => c.questions > 0, part: 'Morning: answer people first', title: 'Answer shopper questions on the site',
    sub: 'Questions asked under products and cars',
    info: (c) => (c.questions ? `${plural(c.questions, 'question')} waiting` : 'None waiting'),
    to: '/admin/marketing/questions', open: 'Questions',
    how: ['Answer only what you are sure of: size, colour, how it works, where it is.', 'Price, delivery or a car\u2019s papers you are not sure of: ask Abubakr first.', 'Your answer shows on the product page, so write it for every buyer, not only one.'],
  },
  {
    id: 'calls', need: (c) => c.calls > 0, part: 'Midday: people', title: 'Call or message people waiting on us',
    sub: 'Buyers who asked for something, follow-ups and new applications',
    info: (c) => (c.calls ? `${plural(c.calls, 'person', 'people')}: ${c.callNames}` : 'Nobody waiting right now'),
    to: '/admin#mt-calls', open: 'Show list',
    how: ['Open the list at the top of this page.', 'Call first. If they do not pick up, send a WhatsApp.', 'After each call, write what they said in Leads so nobody is called twice.'],
  },
  {
    id: 'bizcalls', need: (c) => c.bizCalls > 0, part: 'Midday: people', title: 'Call the businesses on today\u2019s list',
    sub: 'Each one shows who to ask for and what to say',
    info: (c) => `${plural(c.bizCalls, 'business', 'businesses')} to call today`,
    to: '/admin/marketing/calls', open: 'Calls',
    how: ['Open Calls: each business shows its number, who to ask for and what to offer.', 'Call, then tap what happened (no answer, call back, interested). The system brings them back on the right day.', 'If a name is wrong or the person has left, just say so on the call and note it. Nothing needs approving.'],
  },
  {
    id: 'welcome', need: (c) => c.welcome > 0, part: 'Midday: people', title: 'Welcome new affiliates and sellers',
    sub: 'Everyone who joined in their first days',
    info: (c) => (c.welcome ? `${plural(c.welcome, 'person', 'people')} to welcome` : 'Everyone has been welcomed'),
    to: '/admin#mt-welcome', open: 'Open',
    how: ['Tap WhatsApp next to each new person: a welcome message is ready.', 'Affiliates: help them share their first link. Sellers: help them add their first product.', 'Stay with them until their first share or listing.'],
  },
  {
    id: 'affiliates', need: (c) => c.quiet > 0, part: 'Midday: people', title: 'Check on quiet affiliates',
    sub: 'Affiliates with no sale in 2 weeks',
    info: (c) => (c.quiet ? `${plural(c.quiet, 'affiliate')} to check on` : 'Everyone is active or was checked this week'),
    to: '#md-quiet', open: 'Open',
    how: ['The list is lower on this page: affiliates with no sale in 2 weeks.', 'Message each one: ask how it is going and offer to help choose products to share.', 'Anyone who needs more help: arrange a call and tell Abubakr in your day report.'],
  },
  {
    id: 'video', part: 'Afternoon: post and share', title: 'Make today\u2019s video or car post',
    sub: 'One good post a day is better than many weak ones',
    to: '/admin/videos', open: 'Video maker',
    how: ['Pick one product or car that people are asking about.', 'No music. A nasheed without instruments is fine. Never Quran in adverts.', 'Show the price clearly and end with: order on zamarket.shop or WhatsApp 096 189 0260.'],
  },
  {
    id: 'post', part: 'Afternoon: post and share', title: 'Post it on Facebook, Instagram and TikTok',
    sub: 'The same post on all three ZaMarket pages',
    to: (l) => l.facebook || 'https://www.facebook.com', open: 'Facebook page',
    how: ['Post as ZaMarket, not as yourself: check the name before you post.', 'On Instagram you can turn on Share to Facebook so it goes on both.', 'Put the product link in the caption so the visits are counted.'],
  },
  {
    id: 'groups', part: 'Afternoon: post and share', title: 'Facebook groups: join and share',
    sub: 'Join 2 or 3 new groups and share in 2 or 3',
    info: (c) => `${c.groupsJoined} joined today, shared in ${plural(c.groupsShared, 'group')} today`,
    to: '#md-groups', open: 'Groups list',
    how: ['Join 2 or 3 Lusaka buying and selling groups, then add each one to Your Facebook groups.', 'Share today\u2019s post in 2 or 3 groups that allow selling. Change the words and photo each time.', 'Tap I shared here after posting, so we learn which groups bring buyers.'],
  },
  {
    id: 'report', part: 'End of the day', title: 'Finish your day: numbers and report',
    sub: 'Write today\u2019s numbers, then one tap sends Abubakr your report on WhatsApp',
    how: ['Count the people you called or messaged today and the posts you made.', 'In the note, write anything important: a complaint, a big buyer, an idea.', 'Tap Send. WhatsApp opens with your report written; press send there.'],
  },
]

// Only the steps that matter today: a step with nothing to do (no order
// waiting, no questions, nobody to call or welcome) is left out, unless it
// was already ticked today.
export function stepsFor(counts, done = new Set()) {
  return DAY_STEPS.filter((s) => !s.need || s.need(counts) || done.has(s.id))
}

// One box for a Facebook group: a pasted link or a typed name. From a link
// like facebook.com/groups/lusakabuyandsell the name is read from the
// address; a number-only address gets a plain name she can see is a link.
export function groupFromInput(raw) {
  const t = String(raw || '').trim()
  if (!t) return { name: '', link: '' }
  const m = t.match(/^(?:https?:\/\/)?(?:[a-z0-9-]+\.)*(?:facebook\.com|fb\.com)\/groups\/([^/?#\s]+)/i)
  if (!m) return { name: t.slice(0, 160), link: '' }
  const link = `https://www.facebook.com/groups/${m[1]}`
  const slug = decodeURIComponent(m[1])
  const name = /^\d+$/.test(slug) ? `Facebook group ${slug.slice(-6)}` : slug.replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase())
  return { name, link }
}

export function shortSince(t) {
  const days = Math.floor((Date.now() - new Date(t).getTime()) / 86400000)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 14) return `${days} days ago`
  return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

export function dayReport({ firstName, steps, done, counts, calls, posts, note, groups }) {
  const day = new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })
  const tickedN = steps.filter((s) => done.has(s.id) || s.id === 'report').length
  const left = steps.filter((s) => s.id !== 'report' && !done.has(s.id)).map((s) => `- ${s.title}`)
  return [
    `Assalamu alaikum Abubakr. My day report, ${day}:`,
    `${tickedN} of ${steps.length} steps done.`,
    `People called or messaged: ${Number(calls) || 0}`,
    `Posts made: ${Number(posts) || 0}`,
    `Facebook groups: joined ${counts.groupsJoined} today, shared in ${counts.groupsShared} today (${groups} in my list)`,
    left.length ? `Not done today:\n${left.join('\n')}` : 'Everything on the list is done.',
    note ? `Note: ${String(note).trim()}` : '',
    firstName ? `${firstName}` : '',
  ].filter(Boolean).join('\n')
}
