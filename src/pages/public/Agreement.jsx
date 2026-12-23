// One written agreement, as the buyer and the seller keep it. Opened from the
// link in the agreement email; the link's key is the only way in.
import { useEffect, useState } from 'react'
import { useLocation, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { money } from '../../lib/format'
import { AGREEMENT_TITLE } from '../../lib/agreements'
import { Loading } from '../../components/ui'
import { downloadDoc } from '../../lib/docDownload'
import { LEGAL_LINE } from '../../lib/company'

const day = (t) => (t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : '')

export default function AgreementPage() {
  const { ref } = useParams()
  const key = new URLSearchParams(useLocation().search).get('k') || ''
  const [a, setA] = useState(undefined)
  const [busy, setBusy] = useState(false)
  const pdf = async () => {
    setBusy(true)
    try { await downloadDoc('agreement', { ref: a.ref, key }) } catch { window.print() }
    setBusy(false)
  }
  useEffect(() => {
    document.title = 'Your agreement | ZaMarket'
    const m = document.createElement('meta'); m.name = 'robots'; m.content = 'noindex,nofollow'; document.head.appendChild(m)
    supabase.rpc('get_agreement', { p_ref: ref, p_key: key }).then(({ data }) => setA(data || null), () => setA(null))
    return () => m.remove()
  }, [ref, key])

  if (a === undefined) return <Loading />
  if (!a) return <div className="card empty agr-missing"><h3>Agreement not found</h3><p>Open it from the link in your agreement email. If it still does not open, WhatsApp us on 096 189 0260 with your order number.</p></div>

  return (
    <article className="agr">
      <header className="agr-head">
        <div>
          <span className="agr-brand">ZaMarket</span>
          <h1>{AGREEMENT_TITLE[a.kind]}</h1>
          <p className="agr-sub">Agreement {a.ref} · Order {a.order_number} · Made on {day(a.paid_at)}</p>
        </div>
        <span className="agr-print">
          <button type="button" className="btn primary" disabled={busy} onClick={pdf}>{busy ? 'Preparing…' : 'Download PDF'}</button>
          <button type="button" className="btn ghost" onClick={() => window.print()}>Print</button>
        </span>
      </header>

      <section className="agr-parties">
        <div><span>Buyer</span><strong>{a.buyer_name}</strong></div>
        <div><span>Seller</span><strong>{a.seller_name}</strong></div>
        <div><span>{a.kind === 'salam' ? 'Price paid in full' : 'Paid'}</span><strong>{money(a.price)}</strong>{a.kind === 'wakala' && <em>Item money {money(a.item_cost)} · fee {money(a.service_fee)}</em>}</div>
        {a.kind === 'salam' && <div><span>Deliver by</span><strong>{day(a.deliver_by)}</strong>{a.deliver_to && <em>to {a.deliver_to}</em>}</div>}
      </section>

      <section className="agr-item">
        <span>Item</span>
        <strong>{a.quantity} × {a.item_name}</strong>
        {a.item_spec && <p>{a.item_spec}</p>}
      </section>

      <section>
        <h2>Terms</h2>
        <ol className="agr-terms">{(a.terms || []).map((t, i) => <li key={i}>{t}</li>)}</ol>
      </section>

      <section className="agr-sign">
        <div><span>Agreed by the seller</span><strong>{a.seller_name}</strong><em>{a.seller_agreed_at ? day(a.seller_agreed_at) : 'when listing the item'}{a.seller_signer ? ` · ${a.seller_signer}` : ''}</em></div>
        <div><span>Agreed by the buyer</span><strong>{a.buyer_name}</strong><em>at checkout{a.buyer_agreed_at ? `, ${day(a.buyer_agreed_at)}` : ''}</em></div>
        <div><span>Witnessed by ZaMarket: price received in full</span><strong>{money(a.price)}</strong><em>{day(a.paid_at)}</em></div>
      </section>

      <div className="agr-foot">{LEGAL_LINE} · zamarket.shop · hello@zamarket.shop · 096 189 0260</div>
    </article>
  )
}
