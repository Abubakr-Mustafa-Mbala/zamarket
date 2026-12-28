import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { Modal, Field, Select, Input, useToast } from '../../components/ui'

// Paying money: say how it was sent and the transaction reference. ZaMarket
// then writes a numbered payout statement and emails it as a PDF.
const METHODS = ['Airtel Money', 'MTN Mobile Money', 'Zamtel Money', 'Bank transfer', 'Cash']
export default function PayBox({ ask, onClose, onPaid }) {
  const toast = useToast()
  const [method, setMethod] = useState(METHODS[0])
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  // Cash has no reference; for the others it is optional (it goes on the statement when given).
  const cash = method === 'Cash'
  const go = async () => {
    setBusy(true)
    const { data, error } = await supabase.rpc('pay_out', { p_kind: ask.kind, p_ids: ask.ids || [], p_method: method, p_reference: cash ? null : reference.trim() || null, ...(ask.bonusIds?.length ? { p_bonus_ids: ask.bonusIds } : {}) })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast(`Paid. Statement ${data.number}${data.emailed ? ' emailed to them' : ' saved (they have no email on file)'}`)
    onPaid(); onClose()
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
