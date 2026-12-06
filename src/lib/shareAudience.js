// Who is sharing: a customer, an affiliate or the seller. Decides the words
// and the poster options the share sheet offers.
export function shareAudience(role) {
  if (role === 'reseller') return 'affiliate'
  if (role === 'vendor' || ['founder', 'ops', 'finance', 'delivery'].includes(role)) return 'seller'
  return 'customer'
}
