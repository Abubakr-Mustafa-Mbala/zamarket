import { supabase } from '../lib/supabase'
import { useData } from '../lib/useData'
import { money, date, n } from '../lib/format'
import { BONUS_WHY } from '../lib/moneyRules'

// Bonuses a seller or affiliate has earned, beside their normal payments, so
// nobody has to ask for one.
export default function BonusList({ rows }) {
  const list = (rows || []).filter((b) => ['eligible', 'paid'].includes(b.status))
  if (!list.length) return null
  return (
    <section className="card">
      <h3 className="mb">Your bonuses</h3>
      {list.map((b) => <div key={b.id} className="pp-row"><div><b>{BONUS_WHY[b.kind] || 'Bonus'}</b><span>{b.order?.order_number ? `Order #${b.order.order_number}, ` : ''}{date(b.created_at)}</span></div><div className="pp-do"><b>{money(b.amount)}</b><small>{b.status === 'paid' ? 'Paid' : 'To be paid to you'}</small></div></div>)}
    </section>
  )
}

export function AffiliateBonusRules() {
  const { data } = useData(async () => (await supabase.rpc('affiliate_bonus_rules')).data, [])
  if (!data) return null
  return (
    <section className="card">
      <h3 className="mb">What ZaMarket pays you</h3>
      <p className="small">Your commission on every order from your link, {n(data.hours)} hours after it is delivered.</p>
      {n(data.first_sale) > 0 && <p className="small">{money(data.first_sale)} extra when you make the first affiliate sale of a product.</p>}
      {n(data.repeat) > 0 && <p className="small">{money(data.repeat)} when a customer you brought orders again without your link.</p>}
    </section>
  )
}
