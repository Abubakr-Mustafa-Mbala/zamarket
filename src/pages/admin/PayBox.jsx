import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Modal, Field, Select, Input, useToast } from '../../components/ui'
import PaymentPicture from '../../components/PaymentPicture'
import { money } from '../../lib/format'
import { waNumber } from '../../lib/phone'
import { downloadDoc } from '../../lib/docDownload'

// Paying money: say how it was sent and the transaction reference. ZaMarket
// then writes a numbered payout statement and emails it as a PDF.
const METHODS = ['Airtel Money', 'MTN Mobile Money', 'Zamtel Money', 'Bank transfer', 'Cash']
export default function PayBox({ ask, onClose, onPaid }) {
  const toast = useToast()
  const [method, setMethod] = useState(METHODS[0])
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [paid, setPaid] = useState(null)
  const [picture, setPicture] = useState(false)
  // Cash has no reference; for the others it is optional (it goes on the statement when given).
  const cash = method === 'Cash'
  const go = async () => {
    setBusy(true)
    const { data, error } = await supabase.rpc('pay_out', { p_kind: ask.kind, p_ids: ask.ids || [], p_method: method, p_reference: cash ? null : reference.trim() || null, ...(ask.bonusIds?.length ? { p_bonus_ids: ask.bonusIds } : {}) })
    setBusy(false)
    if (error) return toast(error.message, true)
    const { data: s } = await supabase.from('payout_statements').select('payee_name,payee_phone,total,method,lines').eq('id', data.id).maybeSingle()
    setPaid({ ...data, ...(s || {}) })
  }
  // The page behind is refreshed when this closes, so the next steps stay open.
  const done = () => { onPaid(); onClose() }
  if (paid) {
    const what = (paid.lines || []).map((l) => `${money(l.amount)}: ${/^Bonus:/.test(l.label) ? l.label : `order #${l.order_number}, ${l.label}`}`.trim()).join('\n')
    const words = `Hi ${String(paid.payee_name || '').split(' ')[0]}, ZaMarket has sent you ${money(paid.total)} by ${paid.method}.\n\n${what}\n\nYour statement ${paid.number} is in your ZaMarket account${paid.emailed ? ' and in your email' : ''}. Thank you.`
    return (
      <Modal title="Paid" onClose={done}>
        <div className="stack-sm">
          <p>{paid.emailed ? `Statement ${paid.number} is on its way to their email. It says what the money is for.` : `Statement ${paid.number} is saved in their account. They have no email on file, so tell them on WhatsApp.`}</p>
          {paid.payee_phone && <a className="btn big" href={`https://wa.me/${waNumber(paid.payee_phone)}?text=${encodeURIComponent(words)}`} target="_blank" rel="noreferrer">Tell them on WhatsApp</a>}
          <button type="button" className="btn big" onClick={() => setPicture(true)}>Make a picture to post, name hidden</button>
          <button type="button" className="btn big" onClick={() => downloadDoc('statement', { id: paid.id }).catch((e) => toast(e.message, true))}>Download the statement</button>
          <button type="button" className="btn primary big" onClick={done}>Done</button>
        </div>
        {picture && <PaymentPicture id={paid.id} onClose={() => setPicture(false)} />}
      </Modal>
    )
  }
  return (
    <Modal title="Mark as paid" onClose={onClose}>
      <div className="stack-sm">
        <p>{ask.text}</p>
        <Field label="How did you send it?"><Select value={method} onChange={setMethod}>{METHODS.map((m) => <option key={m}>{m}</option>)}</Select></Field>
        {!cash && <Field label="Transaction reference (optional)" hint="From the confirmation message, if you have it. It goes on their payout statement."><Input value={reference} onChange={setReference} placeholder="e.g. MP241215.1142.A1" /></Field>}
        <p className="tiny muted">Paid items cannot be changed. A numbered statement is emailed to them as a PDF, with a copy to hello@zamarket.shop.</p>
        <div className="btn-row">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={go}>{busy ? 'Saving…' : ask.confirm}</button>
        </div>
      </div>
    </Modal>
  )
}
