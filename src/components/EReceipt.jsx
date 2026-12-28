import BrandMark from './BrandMark'
import QrCode from './QrCode'
import { LEGAL_LINE } from '../lib/company'
import '../receipt.css'

// The electronic receipt on screen. The downloaded one (receiptPdf in
// lib/pdfDocs.js) has the same design; change both together.
const kwacha = (v) => 'K' + Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const METHOD = { airtel_money: 'Airtel Money', mtn_money: 'MTN Mobile Money', zamtel_money: 'Zamtel Money', cash: 'Cash', card: 'Card', bank: 'Bank transfer', mobile_money: 'Mobile money' }
const when = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Lusaka' })

export default function EReceipt({ r, link }) {
  const items = r.items || []
  const facts = [['For', r.buyer?.name], ['Paid by', METHOD[r.method] || String(r.method || 'Mobile money').replace(/_/g, ' ')], ['Phone', r.buyer?.phone], ['Reference', r.reference], ['Deliver to', r.buyer?.address], ['Order', `#${r.order_number}`]].filter((x) => x[1])
  return (
    <article className="erc" aria-label={`Receipt ${r.number}`}>
      <header>
        <div className="erc-brand"><BrandMark size={52} /><b>ZaMarket</b><span>Receipt</span></div>
        <small>Total paid</small>
        <div className="erc-sum"><strong>{kwacha(r.total).replace(/\.00$/, '')}</strong><i>PAID</i></div>
        <div className="erc-meta"><span>{when(r.issued_at)}</span><span>No. {r.number}</span></div>
      </header>
      <section>
        <h3>What you bought{items.length > 1 ? ` (${items.length})` : ''}</h3>
        {items.map((i, k) => (
          <div className="erc-item" key={k}><div><b>{i.name}</b><b>{kwacha(i.amount)}</b></div>
            <small>{Number(i.qty) > 1 ? `${i.qty} x ${kwacha(i.price)}, sold by ` : 'Sold by '}{i.seller || 'ZaMarket'}</small>{i.note && <small>{i.note}</small>}</div>
        ))}
        <div className="erc-row"><span>Items</span><span>{kwacha(r.subtotal)}</span></div>
        {Number(r.discount) > 0 && <div className="erc-row"><span>Discount</span><span>-{kwacha(r.discount)}</span></div>}
        <div className="erc-row"><span>Delivery</span><span>{Number(r.delivery_fee) > 0 ? kwacha(r.delivery_fee) : 'Included'}</span></div>
        <div className="erc-row total"><span>Total</span><span>{kwacha(r.total)}</span></div>
        <dl>{facts.map(([a, b]) => <div key={a}><dt>{a}</dt><dd>{b}</dd></div>)}</dl>
        <a className="erc-go" href={link}>See your order</a>
        <div className="erc-real"><QrCode value={link} size={84} /><div><b>Is this receipt real?</b><p>Scan this code or tap the button. It opens the order on zamarket.shop, not a copy.</p></div></div>
      </section>
      <footer><b>Something not right?<br />WhatsApp 096 189 0260</b><span>hello@zamarket.shop</span><small>{LEGAL_LINE}</small></footer>
    </article>
  )
}
