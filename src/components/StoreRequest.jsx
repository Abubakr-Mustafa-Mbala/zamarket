import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { Modal, useToast } from './ui'
import { track } from '../lib/traffic'
import { useSentBy } from '../lib/cart'

// "Make a request" on a seller's store: a special order, a big order,
// something not in the shop (and, for a lunch kitchen, an extra lunch day).
// The examples fit the shop: lunch examples only where there is a lunch plan. It reaches the ZaMarket
// team as a lead (the seller attached), and the team replies on WhatsApp or
// by phone. No payment, no promise: we reply with what can be done.
const LUNCH_KINDS = [
  ['extra_day', 'Extra lunch day', 'e.g. Saturday lunch for 6 people at our office', 'e.g. Saturday 29 November, lunchtime'],
  ['event', 'Event or group order', 'e.g. 40 lunches for a workshop on Friday', 'e.g. Friday, 12:30'],
  ['special', 'Special order', 'Tell us exactly what you would like', 'e.g. by Friday'],
  ['other', 'Something else', 'Tell us what you need', 'e.g. by Friday'],
]
const KINDS = [
  ['special', 'Special order', 'e.g. the same item in another size or colour', 'e.g. by Friday'],
  ['big', 'Big or group order', 'e.g. 20 of these for our office', 'e.g. by the end of the month'],
  ['find', 'Something not in the shop', 'e.g. do you also have it in black?', 'e.g. this week'],
  ['other', 'Something else', 'Tell us what you need', 'e.g. by Friday'],
]
export const requestKinds = (lunch) => (lunch ? LUNCH_KINDS : KINDS)

export function StoreRequestForm({ store, lunch = false, kind: startKind, onClose }) {
  const toast = useToast()
  const sentBy = useSentBy()
  const kinds = requestKinds(lunch)
  const [f, setF] = useState({ kind: startKind || kinds[0][0], what: '', when: '', name: '', phone: '', reply: 'whatsapp' })
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const pickd = kinds.find((k) => k[0] === f.kind) || kinds[3]
  const hint = pickd[2]
  const send = async (e) => {
    e.preventDefault()
    setBusy(true)
    const { data, error } = await supabase.rpc('submit_store_request', { payload: { store: store.slug, ...f, ref: sentBy || null } })
    setBusy(false)
    if (error) return toast(/function .* does not exist|Could not find the function/i.test(error.message) ? 'Requests are not switched on yet.' : error.message, true)
    track('request', { store: store.id })
    setDone(data)
  }
  return (
    <Modal title={done ? 'We have your request' : `Ask ${store.business_name || 'the shop'}`} onClose={onClose}>
      {done ? (
        <div className="stack center">
          <p>Thank you, {f.name.split(' ')[0]}. We will reply on {f.reply === 'call' ? 'a call to' : 'WhatsApp at'} {f.phone} with what can be done.</p>
          <div className="voucher" style={{ fontSize: '1.2rem' }}>Ref {done.reference}</div>
          <p className="tiny muted">This is a request, not an order. Nothing is booked or paid until we agree it with you.</p>
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </div>
      ) : (
        <form className="stack sr-form" onSubmit={send}>
          <div className="sr-kinds">{kinds.map(([k, l]) => <button key={k} type="button" className={f.kind === k ? 'on' : ''} onClick={() => setF((x) => ({ ...x, kind: k }))}>{l}</button>)}</div>
          <label><span>What would you like?</span><textarea rows={3} maxLength={600} required value={f.what} onChange={set('what')} placeholder={hint} /></label>
          <label><span>When? (optional)</span><input maxLength={80} value={f.when} onChange={set('when')} placeholder={pickd[3]} /></label>
          <div className="sr-two">
            <label><span>Your name</span><input required maxLength={80} value={f.name} onChange={set('name')} autoComplete="name" /></label>
            <label><span>Phone</span><input required inputMode="tel" maxLength={20} value={f.phone} onChange={set('phone')} placeholder="0977 123 456" autoComplete="tel" /></label>
          </div>
          <div className="sr-kinds sr-reply"><span className="small muted">Reply by</span>{[['whatsapp', 'WhatsApp'], ['call', 'Phone call']].map(([k, l]) => <button key={k} type="button" className={f.reply === k ? 'on' : ''} onClick={() => setF((x) => ({ ...x, reply: k }))}>{l}</button>)}</div>
          <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send request'}</button>
          <p className="tiny muted">A request is not an order. We reply with what can be done and the price, and nothing is booked until you agree.</p>
        </form>
      )}
    </Modal>
  )
}
