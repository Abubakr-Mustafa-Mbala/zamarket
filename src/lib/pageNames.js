// The first part of every page's address. Anything else on its own
// (zamarket.shop/<name>) is a shop or an affiliate's short link, and the shop
// page finds out which. A test keeps this list in step with the routes.
export const PAGE_NAMES = new Set([
  'p', 'search', 'sellers', 'store', 'cart', 'checkout', 'order', 'rate', 'review', 'login', 'reset-password', 'recover', 'account',
  'apply', 'affiliates', 'join', 'grow', 'blog', 'admin', 'sell', 'vendor', 'reseller', 'go', 'r', 'v', 'free', 'invite', 'saved', 'categories',
  'about', 'how-it-works', 'protection', 'giveaways', 'motors', 'lunch', 'find', 'cars', 'buy', 'questions', 'agreement',
  'marketing', 'ops', 'finance', 'delivery', 'auth',
])
export function shopOrAffiliateName(path) {
  const m = String(path || '').match(/^\/([^/?#]+)\/?$/)
  return m && !PAGE_NAMES.has(m[1].toLowerCase()) ? m[1] : ''
}
