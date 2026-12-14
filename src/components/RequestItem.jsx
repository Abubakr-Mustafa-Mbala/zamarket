// "Request this item": for things the seller does not have yet. Nothing is
// paid and nothing is sold. The seller sees how many people asked, buys it
// with their own money, and tells everyone who asked when it arrives.
import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'

export default function RequestItem({ product }) {
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [qty, setQty] = useState(1)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(null)
  const [count, setCount] = useState(0)

  useEffect(() => {
    supabase.rpc('request_count', { p_product: product.id }).then(({ data }) => setCount(Number(data) || 0), () => {})
  }, [product.id])
  useEffect(() => {
    const onOpen = () => setOpen(true)
    window.addEventListener('zm-request', onOpen)
    return () => window.removeEventListener('zm-request', onOpen)
  }, [])

  const send = async (e) => {
    e.preventDefault()
    setErr(''); setBusy(true)
    const { data, error } = await supabase.rpc('request_product', { payload: { product_id: product.id, name, phone, quantity: qty } })
    setBusy(false)
    if (error) return setErr(error.message.replace(/^.*?: /, ''))
    setDone(data?.already ? 'already' : 'ok')
    if (data?.waiting) setCount(data.waiting)
  }

  if (done) {
    return (
      <div className="rq rq-done" role="status">
        <strong>{done === 'already' ? 'You already asked for this' : 'Request sent'}</strong>
        <span>{product.vendor_name || 'The seller'} will WhatsApp you when it arrives. You pay nothing until then, and you decide then whether to buy.</span>
      </div>
    )
  }
  return (
    <div className="rq" id="request">
      {count > 0 && <p className="rq-count">{count === 1 ? '1 person has' : `${count} people have`} asked for this</p>}
      {!open ? (
        <button type="button" className="btn primary block" onClick={() => setOpen(true)}>Request this item</button>
      ) : (
        <form className="rq-form" onSubmit={send}>
          <p className="rq-note">You pay nothing now and nothing is sold. We tell you when it is in stock.</p>
          <div className="rq-two">
            <label><span>Name <i>(optional)</i></span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" placeholder="First name" /></label>
            <label><span>Quantity</span><input type="number" min={1} max={99} value={qty} onChange={(e) => setQty(Math.max(1, Math.min(99, Number(e.target.value) || 1)))} /></label>
          </div>
          <label><span>WhatsApp number</span><input required type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" placeholder="0977 123 456" /></label>
          {err && <p className="rq-err" role="alert">{err}</p>}
          <button type="submit" className="btn primary block" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
        </form>
      )}
    </div>
  )
}
