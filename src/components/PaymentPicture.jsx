import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useData } from '../lib/useData'
import { money, date } from '../lib/format'
import { Loading, Modal, useToast } from './ui'

// Shows the picture of a payment (name hidden) and saves or shares it.
export default function PaymentPicture({ id, proof, onClose }) {
  const toast = useToast(); const [pic, setPic] = useState(null); const [bad, setBad] = useState('')
  useEffect(() => {
    let live = true; let url
    ;(async () => {
      let p = proof
      if (!p) { const { data, error } = await supabase.rpc('payment_proofs', { p_id: id }); if (error) throw new Error(error.message); p = data?.[0] }
      if (!p) throw new Error('This payment went to your own or a test account, so there is no picture. Only payments to other people are proof.')
      const blob = await (await import('../lib/paymentPicture')).paymentPicture(p); url = URL.createObjectURL(blob); if (live) setPic({ blob, url, p })
    })().catch((e) => live && setBad(e.message))
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [id, proof])
  const save = async () => { const r = await (await import('../lib/brandPoster')).handOver(pic.blob, `ZaMarket paid ${pic.p.number}`); if (r === 'saved') toast('Picture saved') }
  return (
    <Modal title="Picture to post" onClose={onClose}>
      {bad ? <p role="alert">{bad}</p> : !pic ? <Loading /> : (
        <div className="stack-sm">
          <img src={pic.url} alt={`${money(pic.p.total)} paid, name hidden`} className="payp-img" />
          <button type="button" className="btn primary big" onClick={save}>Save or share the picture</button>
        </div>
      )}
    </Modal>
  )
}

// The payments we made, for the Proof page. No names reach this page.
export function PaymentProofs() {
  const [open, setOpen] = useState(null)
  const { data, error } = useData(async () => { const { data: d, error: e } = await supabase.rpc('payment_proofs', {}); if (e) throw new Error(e.message); return d || [] }, [])
  if (error || !data) return null
  return (
    <section className="card">
      <h3>Payments we made</h3>
      <p className="small muted mb">Real payments to affiliates and sellers. Make a picture to post; their names never show.</p>
      {data.length ? data.map((p) => (
        <div key={p.id} className="pp-row"><div><b>{p.payee_type === 'reseller' ? 'Affiliate paid' : 'Seller paid'}</b><span>{date(p.paid_at)}, {p.method}</span></div><div className="pp-do"><b>{money(p.total)}</b><button type="button" className="btn sm" onClick={() => setOpen(p)}>Make a picture</button></div></div>
      )) : <p className="small muted">Payments show here after the first one is made.</p>}
      {open && <PaymentPicture proof={open} onClose={() => setOpen(null)} />}
    </section>
  )
}
