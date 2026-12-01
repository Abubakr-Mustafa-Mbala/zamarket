import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { money, datetime, num } from '../../lib/format'
import { Loading } from '../../components/ui'
import { inqLabel, barHeights } from '../../lib/inquiries'

// Sales for the marketing team: orders and sales value by day, by channel and
// by product, and the latest orders. No costs, fees, commissions or profit
// (those stay with the founder).
const STATUS = { pending: 'New', confirmed: 'Confirmed', payment_pending: 'Awaiting payment', paid: 'Paid', processing: 'Being prepared', ready_for_dispatch: 'Ready to send', out_for_delivery: 'On the way', delivered: 'Delivered', completed: 'Completed', refunded: 'Refunded', returned: 'Returned', failed_delivery: 'Delivery failed', customer_unreachable: 'Customer unreachable' }

export default function Sales() {
  const [days, setDays] = useState(30)
  const { data: s, error, loading, reload } = useData(async () => {
    const { data, error: e } = await supabase.rpc('mk_sales', { p_days: days })
    if (e) throw new Error(/does not exist|schema cache/i.test(e.message) ? 'Run SQL 55 in Supabase to switch this on.' : e.message)
    return data
  }, [days])
  if (loading && !s) return <Loading />
  if (error) return <div className="card" role="alert"><strong>Sales could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>
  const heights = barHeights((s.daily || []).map((d) => ({ total: Number(d.sales) })), 0)
  return (
    <div className="stack disc">
      <div className="wanted-stats">
        <div><b>{num(s.today?.orders || 0)}</b><span>orders today · {money(s.today?.sales || 0, { whole: true })}</span></div>
        <div><b>{num(s.orders)}</b><span>orders in {days} days</span></div>
        <div><b>{money(s.sales, { whole: true })}</b><span>sales in {days} days</span></div>
      </div>
      <div className="card stack">
        <div className="wanted-top">
          <b>Sales per day</b>
          <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" style={{ width: 'auto' }}>
            {[7, 14, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}
          </select>
        </div>
        <div className="inq-bars" role="img" aria-label={`Sales per day, ${money(s.sales, { whole: true })} in ${days} days`}>
          {(s.daily || []).map((d, i) => (
            <div key={d.day} className="inq-bar" title={`${d.day}: ${d.orders} order${d.orders === 1 ? '' : 's'}, ${money(d.sales, { whole: true })}`}>
              <span className="inq-n">{d.orders || ''}</span>
              <span className="inq-fill" style={{ height: `${Math.max(heights[i], d.orders ? 4 : 0)}%` }} />
              <span className="inq-day">{new Date(`${d.day}T12:00:00`).getDate()}</span>
            </div>
          ))}
        </div>
        <p className="small muted">The number on each bar is that day's orders; the height is its sales value. Cancelled orders are left out.</p>
      </div>
      <div className="inq-forms">
        <div className="card stack">
          <b>By channel</b>
          <table className="table"><thead><tr><th>Where from</th><th>Orders</th><th>Sales</th></tr></thead><tbody>
            {(s.by_channel || []).length === 0 && <tr><td colSpan={3} className="muted">No orders yet.</td></tr>}
            {(s.by_channel || []).map((c) => <tr key={c.channel}><td>{inqLabel(c.channel)}</td><td>{c.orders}</td><td>{money(c.sales, { whole: true })}</td></tr>)}
          </tbody></table>
        </div>
        <div className="card stack">
          <b>Best sellers</b>
          <table className="table"><thead><tr><th>Product</th><th>Sold</th><th>Sales</th></tr></thead><tbody>
            {(s.top_products || []).length === 0 && <tr><td colSpan={3} className="muted">No orders yet.</td></tr>}
            {(s.top_products || []).map((p) => <tr key={p.slug}><td>{p.name}</td><td>{p.qty}</td><td>{money(p.sales, { whole: true })}</td></tr>)}
          </tbody></table>
        </div>
      </div>
      <div className="card stack">
        <b>Latest orders</b>
        <div className="disc-scroll"><table className="table"><thead><tr><th>Order</th><th>When</th><th>What</th><th>Where from</th><th>Affiliate</th><th>Status</th><th>Total</th></tr></thead><tbody>
          {(s.recent || []).length === 0 && <tr><td colSpan={7} className="muted">No orders in this period.</td></tr>}
          {(s.recent || []).map((o) => (
            <tr key={o.number}><td>#{o.number}</td><td className="small">{datetime(o.at)}</td><td className="small">{o.items}</td><td className="small">{inqLabel(o.channel || 'marketplace')}</td><td className="small">{o.affiliate || '—'}</td><td className="small">{STATUS[o.status] || o.status}</td><td>{money(o.total, { whole: true })}</td></tr>
          ))}
        </tbody></table></div>
      </div>
    </div>
  )
}
