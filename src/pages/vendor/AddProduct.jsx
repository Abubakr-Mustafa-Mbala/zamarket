import { useEffect, useRef, useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { money } from '../../lib/format'
import { uploadPhoto } from '../../lib/photos'
import { useDepartments } from '../../lib/departments'
import { useToast } from '../../components/ui'
import PriceMaths from '../../components/PriceMaths'
import { STEPS, CONDITIONS, asksCondition, isServiceDept, blankListing, missing, firstMissing, toRow, stockCall, keepDraft, dropDraft, keptDraft } from '../../lib/sellerListing'

// Five small steps, one question at a time, made for a phone. What has been
// typed stays on the phone until it is sent, so nothing is lost on a bad line.
const MAX_PHOTOS = 8

export default function AddProduct({ vendorId, start, reason, sent, onClose, onSaved, onFullForm }) {
  const toast = useToast()
  const { user } = useAuth()
  const DEPARTMENTS = useDepartments()
  const fresh = !start
  const [kept] = useState(() => (fresh ? keptDraft(vendorId) : null))
  const [f, setF] = useState(() => start || kept?.f || blankListing())
  const [step, setStep] = useState(() => (start?.id ? 4 : kept?.step || 0))
  const [fixing, setFixing] = useState(false)
  const [warn, setWarn] = useState('')
  const [busy, setBusy] = useState(false)
  const [sending, setSending] = useState(0)
  const [removed, setRemoved] = useState(null)
  const [preview, setPreview] = useState(null)
  const [done, setDone] = useState(false)
  const idRef = useRef(f.id)
  const top = useRef(null)
  const set = (k, v) => { setWarn(''); setF((c) => ({ ...c, [k]: v })) }
  const service = isServiceDept(f.category)

  useEffect(() => { if (fresh && !done) keepDraft(vendorId, f, step) }, [f, step, fresh, done, vendorId])
  useEffect(() => { top.current?.scrollIntoView?.({ block: 'start' }) }, [step, done])
  useEffect(() => {
    const amount = Number(f.take)
    setPreview(null)
    if (!(amount > 0)) return undefined
    let live = true
    const t = setTimeout(() => supabase.rpc('price_preview', { p_take: amount }).then(({ data }) => { if (live && data) setPreview(data) }, () => {}), 250)
    return () => { live = false; clearTimeout(t) }
  }, [f.take])

  const addPhotos = async (files) => {
    const room = MAX_PHOTOS - f.images.length
    if (files.length > room) toast(`Up to ${MAX_PHOTOS} photos. The first ${room} were taken.`)
    setWarn('')
    for (const file of files.slice(0, room)) {
      setSending((c) => c + 1)
      try {
        const url = await uploadPhoto(file)
        setF((c) => ({ ...c, images: [...c.images, url] }))
      } catch { setWarn('One photo did not go through. Check your internet and add it again.') } finally { setSending((c) => c - 1) }
    }
  }
  const takeOut = (i) => { setRemoved({ url: f.images[i], at: i }); set('images', f.images.filter((_, k) => k !== i)) }
  const putBack = () => { const a = [...f.images]; a.splice(removed.at, 0, removed.url); set('images', a); setRemoved(null) }
  const makeMain = (i) => set('images', [f.images[i], ...f.images.filter((_, k) => k !== i)])

  const next = () => {
    if (sending) return setWarn('Your photos are still loading. One moment.')
    const m = missing(step, f)
    if (m) return setWarn(m)
    setWarn('')
    if (fixing) { setFixing(false); return setStep(4) }
    return setStep(step + 1)
  }
  const back = () => { setWarn(''); if (fixing) { setFixing(false); return setStep(4) } return step ? setStep(step - 1) : onClose() }
  const fix = (i) => { setWarn(''); setFixing(true); setStep(i) }

  // Saved as a draft first, then the count, then sent: if the line drops half
  // way, trying again carries on with the same product and never makes two.
  const save = async (send) => {
    const row = toRow(f)
    if (idRef.current) {
      const { error } = await supabase.from('products').update({ ...row, status: 'draft' }).eq('id', idRef.current)
      if (error) throw error
    } else {
      const { data, error } = await supabase.from('products').insert({ ...row, price: 0, status: 'draft', owner_type: 'vendor', vendor_id: vendorId, created_by: user.id }).select('id').single()
      if (error) throw error
      idRef.current = data.id
      setF((c) => ({ ...c, id: data.id }))
    }
    const count = missing(3, f) ? null : stockCall(f)
    if (count) { const { error } = await supabase.rpc('vendor_set_stock', { p_product: idRef.current, ...count }); if (error) throw error }
    if (send) { const { error } = await supabase.from('products').update({ status: 'submitted' }).eq('id', idRef.current); if (error) throw error }
  }
  const run = async (send) => {
    if (sending) return setWarn('Your photos are still loading. One moment.')
    if (send) { const m = firstMissing(f); if (m >= 0) { fix(m); return setWarn(missing(m, f)) } }
    setBusy(true); setWarn('')
    try {
      await save(send)
      dropDraft(vendorId)
      onSaved()
      if (send) setDone(true)
      else { toast('Saved. Open it in My products when you are ready.'); onClose() }
    } catch (e) {
      setWarn(/fetch|network|load failed/i.test(e.message || '') ? 'Your internet dropped. Nothing is lost: tap the button again.' : e.message || 'It did not save. Tap the button again.')
    } finally { setBusy(false) }
    return undefined
  }
  const again = (same) => {
    idRef.current = null
    setF(same ? { ...f, id: null, images: [] } : blankListing())
    setDone(false); setFixing(false); setWarn(''); setRemoved(null); setStep(0)
  }
  const startOver = () => { dropDraft(vendorId); again(false) }

  if (done) {
    return (
      <div className="wizard ap" ref={top}>
        <div className="ap-done">
          <img src={f.images[0]} alt="" />
          <h1>Sent to ZaMarket</h1>
          <p>We check <b>{f.name}</b> and put it in the shop. You get a message here when customers can see it.</p>
        </div>
        <button type="button" className="btn big primary" onClick={() => again(false)}>Add another product</button>
        <button type="button" className="btn big" onClick={() => again(true)}>Add one like this</button>
        <button type="button" className="btn big ghost" onClick={onClose}>See my products</button>
      </div>
    )
  }

  const whenText = service ? ({ at_customer: 'You go to the customer', online: 'By phone or online' }[f.where] || 'They come to you') : f.have === 'now' ? `${f.count} in stock` : f.have === 'always' ? 'You always have it' : `Made to order, ready in ${f.days} day${f.days === '1' ? '' : 's'}`
  const checks = [
    [1, 'Name', f.name],
    [1, 'Where', f.category],
    [1, 'About it', `${asksCondition(f.category) && f.condition ? `${f.condition}. ` : ''}${f.about}`],
    [2, 'You receive', Number(f.take) > 0 ? money(f.take) : ''],
    [2, 'Customers pay', preview ? money(preview.shelf) : ''],
    [3, service ? 'Where you do it' : 'How many', whenText],
    ...(f.sizes || f.colours ? [[3, 'Choices', [f.sizes, f.colours].filter(Boolean).join('; ')]] : []),
  ]

  return (
    <div className="wizard ap" ref={top}>
      <div className="wizard-top">
        <button type="button" className="btn sm" onClick={onClose}>Close</button>
        <div className="dots" aria-hidden>{STEPS.map((s, i) => <span key={s} className={i <= step ? 'on' : ''} />)}</div>
        <span className="small muted">{step + 1} of {STEPS.length}</span>
      </div>
      {reason && <div className="ap-reason"><b>ZaMarket asked you to change this:</b> {reason}</div>}
      {kept && step === kept.step && step > 0 && !fixing && f.name === kept.f.name && <p className="small muted ap-kept">We kept what you started. <button type="button" className="ap-link" onClick={startOver}>Start a new one</button></p>}

      {step === 0 && (
        <>
          <div><h1>Show it</h1><p className="lead">Take clear photos in good light. Show the real item.</p></div>
          <div className="ap-photos">
            {f.images.map((url, i) => (
              <figure key={url} className={i ? '' : 'main'}>
                <img src={url} alt={`Photo ${i + 1}`} />
                {i === 0 ? <figcaption>Main photo</figcaption> : <button type="button" className="ap-main" onClick={() => makeMain(i)}>Make main</button>}
                <button type="button" className="ap-x" onClick={() => takeOut(i)} aria-label={`Remove photo ${i + 1}`}>×</button>
              </figure>
            ))}
            {Array.from({ length: sending }, (_, i) => <figure key={`s${i}`} className="ap-wait"><span>Loading…</span></figure>)}
          </div>
          {removed && <p className="small">Photo removed. <button type="button" className="ap-link" onClick={putBack}>Put it back</button></p>}
          {f.images.length + sending < MAX_PHOTOS && (
            <div className="ap-add">
              <label className="btn big primary">Take a photo<input type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const x = [...e.target.files]; e.target.value = ''; addPhotos(x) }} /></label>
              <label className="btn big">Choose photos<input type="file" accept="image/*" multiple hidden onChange={(e) => { const x = [...e.target.files]; e.target.value = ''; addPhotos(x) }} /></label>
            </div>
          )}
          <p className="big-hint">One is enough. Three or four from different sides sell better.</p>
        </>
      )}

      {step === 1 && (
        <>
          <h1>What is it?</h1>
          <label className="big-field"><span className="big-label">Name</span>
            <input className="big-input" value={f.name} maxLength={90} onChange={(e) => set('name', e.target.value)} placeholder="Black leather handbag" /></label>
          <div className="big-field"><span className="big-label">Where does it belong?</span>
            <div className="ap-picks">{DEPARTMENTS.map((d) => <button type="button" key={d.name} className={f.category === d.name ? 'on' : ''} aria-pressed={f.category === d.name} onClick={() => set('category', d.name)}>{d.name}</button>)}</div></div>
          {asksCondition(f.category) && (
            <div className="big-field"><span className="big-label">New or used?</span>
              <div className="ap-picks">{CONDITIONS.map((c) => <button type="button" key={c} className={f.condition === c ? 'on' : ''} aria-pressed={f.condition === c} onClick={() => set('condition', f.condition === c ? '' : c)}>{c}</button>)}</div></div>
          )}
          <label className="big-field"><span className="big-label">Tell people about it</span>
            <textarea className="big-input ap-about" rows="4" value={f.about} onChange={(e) => set('about', e.target.value)} placeholder={/food|cake/i.test(f.category) ? 'What is in it, how big it is, how many it feeds' : service ? 'What you do, how long it takes, what is included' : 'Size, material, brand, what comes with it'} />
            <span className="big-hint">You can tap the microphone on your keyboard and say it.</span></label>
        </>
      )}

      {step === 2 && (
        <>
          <h1>Your price</h1>
          <label className="big-field"><span className="big-label">How much do you want to receive?</span>
            <span className="ap-money"><span>K</span><input className="big-input" type="number" inputMode="decimal" min="0" step="any" value={f.take} onChange={(e) => set('take', e.target.value)} placeholder="0" /></span></label>
          {Number(f.take) > 0 && (
            <div className="ap-sum">
              <div><span>You receive</span><b>{money(preview ? preview.vendor_receives : f.take)}</b></div>
              <div><span>Customers pay{preview?.free_delivery ? ', delivery included' : ''}</span><b>{preview ? money(preview.shelf) : '…'}</b></div>
            </div>
          )}
          <p className="big-hint">For each one you sell, you get the amount you typed. We add the rest on top.</p>
          {Number(f.take) > 0 && <details className="small"><summary>How is this worked out?</summary><PriceMaths take={f.take} /></details>}
        </>
      )}

      {step === 3 && (
        <>
          <h1>{service ? 'Where do you do it?' : 'Do you have it now?'}</h1>
          {service ? (
            <div className="ap-rows">{[['at_seller', 'They come to me'], ['at_customer', 'I go to the customer'], ['online', 'By phone or online']].map(([v, t]) => <button type="button" key={v} className={f.where === v ? 'on' : ''} aria-pressed={f.where === v} onClick={() => set('where', v)}><b>{t}</b></button>)}</div>
          ) : (
            <div className="ap-rows">
              {[['now', 'Yes, I have it', 'We count down as they sell'], ['always', 'I always have it', 'You never run out'], ['order', 'I make it when someone orders', 'Tell us how many days you need']].map(([v, t, s]) => (
                <button type="button" key={v} className={f.have === v ? 'on' : ''} aria-pressed={f.have === v} onClick={() => set('have', v)}><b>{t}</b><span>{s}</span></button>
              ))}
            </div>
          )}
          {!service && f.have !== 'always' && (
            <div className="big-field"><span className="big-label">{f.have === 'now' ? 'How many do you have?' : 'How many days do you need?'}</span>
              <Count value={f.have === 'now' ? f.count : f.days} label={f.have === 'now' ? 'How many' : 'Days'} onChange={(v) => set(f.have === 'now' ? 'count' : 'days', v)} /></div>
          )}
          {!service && (
            <details className="ap-more" open={!!(f.sizes || f.colours) || undefined}><summary>Add sizes or colours</summary>
              <label className="big-field"><span className="big-label">Sizes</span><input className="big-input" value={f.sizes} onChange={(e) => set('sizes', e.target.value)} placeholder="S, M, L" /></label>
              <label className="big-field"><span className="big-label">Colours</span><input className="big-input" value={f.colours} onChange={(e) => set('colours', e.target.value)} placeholder="Black, Red" /></label>
              <span className="big-hint">Put a comma between them. Customers choose one when they order.</span>
            </details>
          )}
        </>
      )}

      {step === 4 && (
        <>
          <div><h1>Is this right?</h1><p className="lead">Tap anything you want to change.</p></div>
          <button type="button" className="ap-strip" onClick={() => fix(0)} aria-label="Change the photos">{f.images.length ? f.images.map((u) => <img key={u} src={u} alt="" />) : <span className="bad">Add a photo</span>}</button>
          <div className="ap-check">{checks.map(([s, label, value]) => <button type="button" key={label} onClick={() => fix(s)}><span>{label}</span><b className={value ? '' : 'bad'}>{value || (label === 'Customers pay' ? '…' : 'Missing')}</b><em aria-hidden>Change</em></button>)}</div>
        </>
      )}

      {warn && <p className="ap-warn" role="alert">{warn}</p>}
      <div className="wizard-actions ap-actions">
        {step < 4 || fixing
          ? <><button type="button" className="btn big" onClick={back}>{step === 0 && !fixing ? 'Not now' : 'Back'}</button><button type="button" className="btn big primary" onClick={next}>{fixing ? 'Done' : 'Next'}</button></>
          : <><button type="button" className="btn big" onClick={() => (sent ? onClose() : run(false))} disabled={busy}>{sent ? 'Leave as it was' : 'Finish later'}</button><button type="button" className="btn big primary" onClick={() => run(true)} disabled={busy}>{busy ? 'Sending…' : 'Send to ZaMarket'}</button></>}
      </div>
      {step === 4 && !fixing && f.id && <button type="button" className="ap-link ap-full" onClick={() => onFullForm(f.id)}>Open the full form, with every option</button>}
    </div>
  )
}

export function Count({ value, onChange, label, min = 1 }) {
  const v = parseInt(value, 10) || 0
  return (
    <div className="ap-count">
      <button type="button" onClick={() => onChange(String(Math.max(min, v - 1)))} aria-label="One less">−</button>
      <input inputMode="numeric" value={value} aria-label={label} onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 5))} />
      <button type="button" onClick={() => onChange(String(v + 1))} aria-label="One more">+</button>
    </div>
  )
}
