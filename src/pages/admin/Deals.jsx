import { useEffect, useMemo, useState } from 'react'
import { useOpenParam } from '../../lib/useOpenParam'
import { useWhoSent, whoSentNote } from '../../lib/whoSent'
import { supabase, q } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money, datetime, date, n, title } from '../../lib/format'
import { Badge, Loading, Modal, Field, Input, useToast, Empty, Stat } from '../../components/ui'
import { vehicleDealBreakdown } from '../../lib/vehicleDealMath'

const TABS = [['open', 'Open'], ['agreed', 'Agreed'], ['closed', 'Closed'], ['lost', 'Lost']]
const STATUS_WORD = { enquiry: 'New enquiry', negotiating: 'Talking', agreed: 'Price agreed', closed: 'Sold', lost: 'Lost' }
const TONE = { enquiry: 'warn', negotiating: 'info', agreed: 'ok', closed: 'ok', lost: 'bad' }
const wa = (phone) => `https://wa.me/${String(phone || '').replace(/\D/g, '').replace(/^0/, '260')}`

export default function Deals() {
  const [tab, setTab] = useState('open')
  const [open, setOpen] = useState(null)
  const [recording, setRecording] = useState(false)
  const { data, loading, reload } = useData(() => q(
    supabase.from('deals').select('*,product:products(name,slug),package:product_packages(name),vendor:vendors(business_name),reseller:resellers(full_name,code)').order('created_at', { ascending: false }).limit(300)
  ), [])
  // a notification's link: open that enquiry
  useOpenParam(!!data, (id) => { const d = (data || []).find((x) => x.id === id); if (d) setOpen(d) })
  const rows = (data || []).filter((d) => (tab === 'open' ? ['enquiry', 'negotiating'].includes(d.status) : d.status === tab))
  const counts = useMemo(() => {
    const c = { open: 0, agreed: 0, closed: 0, lost: 0 }
    for (const d of data || []) { if (['enquiry', 'negotiating'].includes(d.status)) c.open++; else c[d.status] = (c[d.status] || 0) + 1 }
    return c
  }, [data])
  const sold = (data || []).filter((d) => d.status === 'closed')
  const feesOwed = sold.filter((d) => d.fee_status !== 'received').reduce((t, d) => t + n(d.marketplace_amount), 0)

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Enquiries and deals</h1>
          <p>For cars and anything where the buyer and the owner talk directly. You introduce them, then record what the owner tells you was paid, so your share is worked out.</p>
        </div>
        <button type="button" className="btn primary" onClick={() => setRecording(true)}>Record a buyer</button>
      </div>

      <div className="grid-4">
        <Stat label="Waiting for you" value={counts.open} tone={counts.open ? 'warn' : ''} />
        <Stat label="Price agreed" value={counts.agreed} />
        <Stat label="Sold" value={counts.closed} sub={money(sold.reduce((t, d) => t + n(d.final_price), 0))} />
        <Stat label="Our fees to collect" value={money(feesOwed)} tone={feesOwed ? 'copper' : ''} />
      </div>

      <div className="tabs">
        {TABS.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l} ({counts[k] || 0})</button>)}
      </div>

      {loading ? <Loading /> : rows.length === 0 ? (
        <Empty title={tab === 'open' ? 'No enquiries waiting' : `Nothing ${tab}`}>
          Enquiries arrive when a customer taps Enquire or Make an offer on an offering set to "enquire first" or "open to offers".
        </Empty>
      ) : (
        <div className="lead-list">
          {rows.map((d) => (
            <button key={d.id} type="button" className="lead-row" onClick={() => setOpen(d)}>
              <span className="lr-main">
                <span className="lr-name">D{d.deal_number} · {d.product?.name} <Badge tone={TONE[d.status]}>{STATUS_WORD[d.status]}</Badge></span>
                <span className="lr-interest">{d.message || 'No message'}</span>
                <span className="lr-meta">
                  <span>{d.customer_name}</span>
                  {d.vendor && <span>for {d.vendor.business_name}</span>}
                  {d.reseller && <span>via {d.reseller.full_name}</span>}
                  <span>{date(d.created_at)}</span>
                </span>
              </span>
              <span className="lr-side">
                <span className="lr-phone">{money(d.final_price ?? d.advertised_price)}</span>
                {d.final_price && d.status === 'closed' && <span className="tiny muted">asked {money(d.advertised_price)}</span>}
              </span>
            </button>
          ))}
        </div>
      )}

      {open && <DealDrawer deal={open} onClose={() => setOpen(null)} onChanged={reload} />}
      {recording && <RecordBuyer onClose={() => setRecording(false)} onDone={() => { setRecording(false); reload() }} />}
    </div>
  )
}

function DealDrawer({ deal: initial, onClose, onChanged }) {
  const toast = useToast()
  const { isStaff, settings } = useAuth()
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [evidence, setEvidence] = useState('')
  const [busy, setBusy] = useState(false)
  const [credit, setCredit] = useState(false)
  const { data, reload } = useData(async () => ({
    deal: await q(supabase.from('deals').select('*,product:products(name),package:product_packages(name),vendor:vendors(business_name),reseller:resellers(full_name,code)').eq('id', initial.id).single()),
    events: await q(supabase.from('deal_events').select('*,user:profiles(full_name)').eq('deal_id', initial.id).order('created_at', { ascending: false })),
  }), [initial.id])
  const d = data?.deal || initial
  const closed = d.status === 'closed'
  const lost = d.status === 'lost'

  const act = async (action, extra = {}) => {
    setBusy(true)
    const { error } = await supabase.rpc('deal_action', {
      p_deal: d.id, p_action: action,
      p_amount: extra.amount !== undefined ? extra.amount : (amount === '' ? null : n(amount)),
      p_note: note || null, p_evidence: extra.evidence || evidence || null,
    })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast({ offer: 'Their offer recorded', counter: 'Your price sent', agree: 'Price agreed', close: 'Sale recorded', lost: 'Marked lost', reopen: 'Reopened', note: 'Note saved', fee_received: 'Fee marked received' }[action] || 'Saved')
    setAmount(''); setNote(''); setEvidence('')
    reload(); onChanged()
  }

  const rate = d.commission_type === 'flat' ? money(d.commission_value) : `${n(d.commission_value)}%`
  const wouldEarn = (price) => (d.commission_type === 'fee_share'
    ? vehicleDealBreakdown(n(price), n(d.fee_pct), n(d.commission_value), !!d.reseller_id).affiliateEarns
    : d.commission_type === 'flat' ? n(d.commission_value) : (n(price) * n(d.commission_value)) / 100)
  const sellerFee = (price) => Math.round(n(price) * n(d.fee_pct)) / 100
  const isFeeShare = d.commission_type === 'fee_share'
  const rateWord = isFeeShare ? `${n(d.commission_value)}% of seller's success fee` : rate

  return (
    <Modal title={`D${d.deal_number} · ${d.product?.name || 'Deal'}`} onClose={onClose} wide>
      <div className="stack">
        <div className="lead-head">
          <div>
            <div className="row"><Badge tone={TONE[d.status]}>{STATUS_WORD[d.status]}</Badge>{d.package && <span className="small muted">{d.package.name}</span>}</div>
            <div className="lead-phone">{d.customer_name} · {d.customer_phone}</div>
          </div>
          <div className="btn-row">
            <a className="btn primary" href={`tel:${d.customer_phone}`}>Call</a>
            <a className="btn buy" href={wa(d.customer_phone)} target="_blank" rel="noreferrer">WhatsApp</a>
          </div>
        </div>

        <dl className="kv">
          <dt>Asking price</dt><dd>{money(d.advertised_price)}</dd>
          {d.final_price != null && <><dt>{closed ? 'Sold for' : 'Agreed at'}</dt><dd className="strong">{money(d.final_price)}</dd></>}
          {d.message && <><dt>Their message</dt><dd>{d.message}</dd></>}
          {d.vendor && <><dt>Vendor</dt><dd>{d.vendor.business_name}</dd></>}
          <dt>Brought by</dt>
          <dd>
            {d.reseller ? <>{d.reseller.full_name} ({d.reseller.code}) · {rateWord}</> : <span className="muted">No affiliate</span>}
            {isStaff && !closed && <> <button type="button" className="btn sm ghost" onClick={() => setCredit((c) => !c)}>{d.reseller ? 'Change' : 'Credit an affiliate'}</button></>}
          </dd>
          {isFeeShare && <><dt>Seller's agreed success fee</dt><dd>{n(d.fee_pct)}% of completed sale</dd></>}
          {closed && isFeeShare && <><dt>Seller receives</dt><dd>{money(n(d.final_price) - n(d.marketplace_amount))}</dd></>}
          {closed && d.reseller && <><dt>Affiliate earns</dt><dd className="copper strong">{money(d.reseller_amount)}</dd></>}
          {closed && <><dt>Seller fee to collect (gross)</dt><dd className="strong">{money(d.marketplace_amount)} {d.fee_status === 'received' ? <span className="badge ok">Received</span> : <span className="badge warn">To collect</span>}</dd></>}
          {closed && isFeeShare && <><dt>ZaMarket retains (before other costs)</dt><dd className="strong">{money(n(d.marketplace_amount) - n(d.reseller_amount))}</dd></>}
          {closed && d.evidence && <><dt>Verified by</dt><dd>{d.evidence}</dd></>}
          {lost && d.lost_reason && <><dt>Lost because</dt><dd>{d.lost_reason}</dd></>}
        </dl>

        {credit && isStaff && !closed && <CreditAffiliate deal={d} onDone={() => { setCredit(false); reload(); onChanged() }} />}

        {!closed && !lost && (
          <div className="log-box stack-sm">
            <div className="form-grid">
              <Field label="Amount" hint={d.reseller ? `At this price the affiliate earns ${money(wouldEarn(amount || d.advertised_price))}` : 'Price being discussed'}>
                <Input money value={amount} onChange={setAmount} placeholder={String(d.advertised_price)} />
              </Field>
              <Field label="Note (optional)"><Input value={note} onChange={setNote} placeholder="What was said" /></Field>
            </div>
            <div className="btn-row">
              <button className="btn" disabled={busy} onClick={() => act('offer')}>Buyer offered this</button>
              <button className="btn" disabled={busy} onClick={() => act('counter')}>Owner asked this</button>
              <button className="btn primary" disabled={busy} onClick={() => act('agree')}>They agreed a price</button>
              <button className="btn sm ghost" disabled={busy} onClick={() => act('note', { amount: null })}>Just save a note</button>
              <button className="btn sm danger" disabled={busy} onClick={() => act('lost', { amount: null })}>Lost</button>
            </div>
          </div>
        )}

        {d.status === 'agreed' && isStaff && (
          <div className="card flat stack-sm">
            <h3>Record the sale</h3>
            <p className="small muted">Do this only after the owner confirms the buyer has paid and the transaction is verified. The seller's success fee and any affiliate portion are calculated on the actual closing price. Vehicle affiliate rewards stay pending until ZaMarket receives the seller's fee.</p>
            {isFeeShare && <p className="small">If this closes at {money(amount || d.final_price || d.advertised_price)}, seller owes {money(sellerFee(amount || d.final_price || d.advertised_price))} in success fees. {d.reseller ? `The affiliate would earn ${money(wouldEarn(amount || d.final_price || d.advertised_price))}.` : 'No tracked affiliate: ZaMarket retains the full fee.'}</p>}
            <div className="form-grid">
              <Field label="Final price"><Input money value={amount} onChange={setAmount} placeholder={String(d.final_price ?? d.advertised_price)} /></Field>
              <Field label="Who confirmed it?" hint="e.g. 'Owner Mr Phiri confirmed by phone, 18 Sept' or a receipt number"><Input value={evidence} onChange={setEvidence} /></Field>
            </div>
            {d.reseller && <p className="small">Reseller {d.reseller.full_name} earns <strong>{money(wouldEarn(amount || d.final_price))}</strong> at that price.</p>}
            <button className="btn buy" disabled={busy} onClick={() => act('close')}>Record the sale</button>
          </div>
        )}

        {closed && isStaff && d.fee_status !== 'received' && (
          <div className="card flat between">
            <span className="small">Seller's gross fee of {money(d.marketplace_amount)} is still to collect.</span>
            <button className="btn sm primary" disabled={busy} onClick={() => act('fee_received', { amount: null })}>Fee received</button>
          </div>
        )}
        {lost && isStaff && <button className="btn" disabled={busy} onClick={() => act('reopen', { amount: null })}>Reopen this deal</button>}

        <div>
          <h3 className="mb">History</h3>
          {(data?.events || []).length === 0 ? <p className="small muted">Nothing yet.</p> : (
            <ol className="history">
              {data.events.map((e) => (
                <li key={e.id}>
                  <span className="h-when">{datetime(e.created_at)}</span>
                  <span className="h-what">
                    <strong>{{ enquiry: 'Enquiry', offer: 'Customer offered', counter: 'We offered', agreed: 'Price agreed', closed: 'Sale recorded', lost: 'Lost', reopened: 'Reopened', note: 'Note' }[e.kind] || title(e.kind)}</strong>
                    {e.amount != null && <> · {money(e.amount)}</>}
                    {e.user?.full_name && <span className="muted"> · {e.user.full_name.split(' ')[0]}</span>}
                    {e.note && <span className="h-note">{e.note}</span>}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </Modal>
  )
}

// Approved affiliates, for picking who brought a buyer.
function useAffiliates() {
  return useData(() => q(supabase.from('resellers').select('id,full_name,code').eq('status', 'approved').order('full_name')), [])
}

// Credit a buyer to an affiliate (or change / remove the credit) before the
// sale is recorded. Every change goes into the deal's history.
function CreditAffiliate({ deal, onDone }) {
  const toast = useToast()
  const { data: affs } = useAffiliates()
  const [code, setCode] = useState(deal.reseller?.code || '')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    setBusy(true)
    const { error } = await supabase.rpc('set_deal_affiliate', { p_deal: deal.id, p_code: code, p_note: note || null })
    setBusy(false)
    if (error) return toast(/function|schema cache/i.test(error.message) ? 'Run the latest SQL update in Supabase first.' : error.message, true)
    toast(code ? 'Buyer credited to the affiliate' : 'Affiliate removed')
    onDone()
  }
  return (
    <div className="card flat stack-sm">
      <h3>Who brought this buyer?</h3>
      <div className="form-grid">
        <Field label="Affiliate">
          <select className="input" value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">No affiliate</option>
            {(affs || []).map((a) => <option key={a.id} value={a.code}>{a.full_name} ({a.code})</option>)}
          </select>
        </Field>
        <Field label="Why (kept in the history)"><Input value={note} onChange={setNote} placeholder="e.g. Buyer messaged Ann on WhatsApp first" /></Field>
      </div>
      <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
    </div>
  )
}

// A buyer who reached us by WhatsApp, a call or in person. Recorded like any
// enquiry, credited to the affiliate who sent them if there is one.
function RecordBuyer({ onClose, onDone }) {
  const toast = useToast()
  const { data: affs } = useAffiliates()
  const { data: cars } = useData(() => q(supabase.from('products').select('id,name,price').eq('status', 'published').in('sales_model', ['negotiate', 'enquire']).order('created_at', { ascending: false })), [])
  const [f, setF] = useState({ product: '', name: '', phone: '', note: '', offer: '', code: '' })
  const who = useWhoSent(f.phone)
  const [touched, setTouched] = useState(false)
  useEffect(() => { if (who?.code && !touched) setF((x) => ({ ...x, code: who.code })) }, [who?.code, touched])
  const [busy, setBusy] = useState(false)
  const save = async (e) => {
    e.preventDefault()
    setBusy(true)
    const { data, error } = await supabase.rpc('submit_enquiry', {
      payload: { product_id: f.product, name: f.name, phone: f.phone, message: `Recorded by ZaMarket. ${f.note}`.trim(), offer_amount: f.offer || null, referral_code: f.code || null },
    })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast(`Recorded as ${data?.reference || 'a new enquiry'}`)
    onDone()
  }
  return (
    <Modal title="Record a buyer" onClose={onClose}>
      <form className="stack" onSubmit={save}>
        <Field label="Which listing">
          <select className="input" required value={f.product} onChange={(e) => setF({ ...f, product: e.target.value })}>
            <option value="">Choose…</option>
            {(cars || []).map((c) => <option key={c.id} value={c.id}>{c.name} · {money(c.price)}</option>)}
          </select>
        </Field>
        <Field label="Buyer's name"><Input value={f.name} onChange={(v) => setF({ ...f, name: v })} required /></Field>
        <Field label="Buyer's phone"><Input type="tel" value={f.phone} onChange={(v) => setF({ ...f, phone: v })} required placeholder="0977 123 456" /></Field>
        <Field label="What they asked (optional)"><Input value={f.note} onChange={(v) => setF({ ...f, note: v })} /></Field>
        <Field label="Their offer (optional)"><Input money value={f.offer} onChange={(v) => setF({ ...f, offer: v })} /></Field>
        <Field label="Brought by an affiliate?" hint="If their WhatsApp message ends with “Ref: …”, choose that affiliate.">
          <select className="input" value={f.code} onChange={(e) => { setTouched(true); setF({ ...f, code: e.target.value }) }}>
            <option value="">No affiliate</option>
            {(affs || []).map((a) => <option key={a.id} value={a.code}>{a.full_name} ({a.code})</option>)}
          </select>
          {who && <small className="good">{whoSentNote(who)}</small>}
        </Field>
        <button className="btn buy block" disabled={busy}>{busy ? 'Saving…' : 'Record'}</button>
      </form>
    </Modal>
  )
}
