import { useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase, q } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { waNumber } from '../../lib/phone'
import { downloadDoc } from '../../lib/docDownload'
import { Loading, useToast } from '../../components/ui'
import EReceipt from '../../components/EReceipt'

// Receipts are electronic only: seen here, emailed, sent on WhatsApp or
// downloaded. Nothing is printed.
export default function Receipt() {
  const { id } = useParams()
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const { data, loading, error } = useData(async () => {
    const o = await q(supabase.from('orders').select('order_number,verify_code,customer:customers(full_name,phone,email)').eq('id', id).single())
    const { data: r, error: e } = await supabase.rpc('document_data', { p_type: 'receipt', p_id: null, p_ref: String(o.order_number), p_key: o.verify_code })
    if (e) throw new Error(e.message)
    return { o, r }
  }, [id])
  const back = <Link to={`/admin/orders/${id}`} className="btn ghost sm">Back to the order</Link>
  if (loading) return <Loading />
  if (error || !data?.r) return (
    <div className="erc-page"><div className="card stack-sm">
      <h2>{error ? 'This receipt could not be opened' : 'No receipt yet'}</h2>
      <p className="small">{error || 'The receipt is made by itself once the order is paid in full. Record the payment on the order first.'}</p>
      <div>{back}</div>
    </div></div>
  )
  const { o, r } = data
  const link = `https://zamarket.shop/order/${o.order_number}?v=${o.verify_code}`
  const words = `Hi ${String(o.customer?.full_name || '').split(' ')[0]}, thank you for your order. Here is your ZaMarket receipt: ${link}`
  const copy = async () => { try { await navigator.clipboard.writeText(link); toast('Link copied') } catch { toast('Could not copy the link', true) } }
  const get = async () => { setBusy(true); try { await downloadDoc('receipt', { ref: o.order_number, key: o.verify_code }) } catch (e) { toast(e.message, true) } setBusy(false) }
  return (
    <div className="erc-page">
      <div className="erc-tools">{back}
        {o.customer?.phone && <a className="btn primary sm" href={`https://wa.me/${waNumber(o.customer.phone)}?text=${encodeURIComponent(words)}`} target="_blank" rel="noreferrer">Send on WhatsApp</a>}
        <button type="button" className="btn sm" onClick={get} disabled={busy}>{busy ? 'Preparing…' : 'Download'}</button>
        <button type="button" className="btn sm" onClick={copy}>Copy the link</button>
      </div>
      {o.customer?.email && <p className="small muted erc-note">A copy goes to {o.customer.email} by itself when the order is paid.</p>}
      <EReceipt r={r} link={link} />
    </div>
  )
}
