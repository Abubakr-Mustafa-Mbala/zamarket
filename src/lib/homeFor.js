// Where each kind of account lands after signing in.
export function homeFor(role) {
  if (role === 'marketing') return '/admin/marketing/inquiries'
  if (['founder', 'ops', 'finance', 'delivery'].includes(role)) return '/admin'
  if (role === 'reseller') return '/sell'
  if (role === 'vendor') return '/vendor'
  return '/account'
}
