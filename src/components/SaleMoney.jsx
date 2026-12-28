import { useState } from 'react'
import { Link } from 'react-router-dom'
import { money, n } from '../lib/format'
import PayBox from '../pages/admin/PayBox'

// Who gets what from one sale. Every kwacha the customer paid is on exactly
// one line, so the lines always add up to what was paid.
const WHO = { seller: 'Seller', affiliate: 'Affiliate', manager: 'Manager', fund: 'Pays for fuel and trips', zamarket: 'Our profit on this sale', cost: 'Cost of goods', friend: 'Customer who brought a friend' }
const BONUS = { first_sale: 'First-sale bonus', repeat_customer: 'Repeat customer bonus', vendor_referral: 'Referral bonus' }
const day = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
const hour = (d) => new Date(d).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })

export function moneyState(p, expected) {
  if (p.state === 'paid') return ['ok', p.at ? `Paid ${day(p.at)}` : 'Paid']
  if (p.state === 'kept') return ['', '']
  if (p.state === 'ready') return ['wait', 'To pay now']
  return ['', !expected && p.at ? `From ${day(p.at)}, ${hour(p.at)}` : 'After delivery']
}

export default function SaleMoney({ sale, onChange, title }) {
  const [pay, setPay] = useState(null)
  if (!sale) return null
  if (sale.closed) return <p className="small muted">This order was {String(sale.status).replace(/_/g, ' ')}, so nobody is owed anything from it.</p>
  const parts = (sale.parts || []).filter((p) => n(p.amount) !== 0 || p.who === 'zamarket')
  const ask = (p) => setPay({
    kind: p.pay, ids: p.ids || [], bonusIds: p.bonus_ids,
    text: `You have sent ${money(p.amount)} to ${p.name}${p.phone ? ` (${p.phone})` : ''} for order #${sale.number}.`, confirm: `Yes, ${money(p.amount)} is sent`,
  })
  return (
    <div className="sm">
      {title}
      <div className="sm-top"><span>{sale.paid ? 'Customer paid' : 'Customer pays'}</span><b>{money(sale.total)}</b></div>
      <div className="sm-bar" aria-hidden>{parts.filter((p) => n(p.amount) > 0).map((p, i) => <i key={i} className={`w-${p.who}`} style={{ flexGrow: n(p.amount) }} />)}</div>
      <ul>
        {parts.map((p, i) => {
          const [tone, word] = moneyState(p, sale.expected)
          return (
            <li key={i} className={`w-${p.who}`}>
              <i className={`sm-dot w-${p.who}`} aria-hidden />
              <div><b>{p.name}</b><small>{p.bonus ? BONUS[p.bonus] || 'Bonus' : WHO[p.who]}</small></div>
              <div className="sm-r">
                <b className={n(p.amount) < 0 ? 'bad' : ''}>{money(p.amount)}</b>
                {word && <small className={tone}>{word}</small>}
                {p.state === 'ready' && p.who !== 'manager' && (p.ids?.length || p.bonus_ids?.length) ? <button type="button" className="btn sm primary" onClick={() => ask(p)}>Pay</button> : null}
                {p.state === 'ready' && p.who === 'manager' && <Link className="btn sm primary" to="/admin/finance?tab=manager">Pay</Link>}
                {p.state === 'ready' && p.who === 'friend' && <Link className="btn sm primary" to="/admin/marketing/referrals">Pay</Link>}
              </div>
            </li>
          )
        })}
      </ul>
      {sale.expected && <p className="tiny muted">This is what is expected. Nobody is owed until the order is delivered and finished.</p>}
      {pay && <PayBox ask={pay} onClose={() => setPay(null)} onPaid={() => onChange?.()} />}
    </div>
  )
}
