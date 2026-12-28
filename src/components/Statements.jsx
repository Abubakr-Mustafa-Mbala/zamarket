// Payout statements: every payment ZaMarket made, numbered, with its PDF.
// Staff see all of them; a seller or affiliate sees only their own (the
// table's own rules decide that).
import { useState } from 'react'
import { supabase, q } from '../lib/supabase'
import { useData } from '../lib/useData'
import { money, date } from '../lib/format'
import { downloadDoc } from '../lib/docDownload'
import { Loading, useToast } from './ui'
import PaymentPicture from './PaymentPicture'

export default function Statements({ staff = false, empty = 'No payouts yet. Each time we pay you, a statement appears here and in your email.' }) {
  const toast = useToast()
  const [busy, setBusy] = useState(null)
  const [picture, setPicture] = useState(null)
  const { data, loading } = useData(() => q(supabase.from('payout_statements').select('id,number,payee_type,payee_name,total,method,reference,paid_at,lines').order('paid_at', { ascending: false }).limit(200)), [])
  const get = async (s) => {
    setBusy(s.id)
    try { await downloadDoc('statement', { id: s.id }) } catch (e) { toast(e.message, true) }
    setBusy(null)
  }
  if (loading) return <Loading />
  if (!data?.length) return <p className="small muted">{empty}</p>
  return (
    <div className="mini-table">
      {data.map((s) => (
        <div key={s.id} className="mini-row">
          <span className="grow">
            <strong>{s.number}{staff ? ` · ${s.payee_name || ''}` : ''}</strong>
            <span className="tiny muted">{date(s.paid_at)} · {s.method}{s.reference ? ` · ref ${s.reference}` : ''} · {(s.lines || []).length} {(s.lines || []).length === 1 ? 'line' : 'lines'}{staff ? ` · ${s.payee_type === 'reseller' ? 'Affiliate' : 'Seller'}` : ''}</span>
          </span>
          <span className="strong money">{money(s.total)}</span>
          {staff && <button className="btn sm" onClick={() => setPicture(s.id)}>Picture to post</button>}
          <button className="btn sm" disabled={busy === s.id} onClick={() => get(s)}>{busy === s.id ? 'Preparing…' : 'PDF'}</button>
        </div>
      ))}
      {picture && <PaymentPicture id={picture} onClose={() => setPicture(null)} />}
    </div>
  )
}
