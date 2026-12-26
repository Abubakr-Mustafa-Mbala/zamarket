import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { Loading, useToast } from '../../components/ui'
import { vehicleOf, vehicleTitle } from '../../lib/vehicle'
import { cleanedPhotos, openPhoto, putBack, putClean, toJpeg } from '../../lib/cleanPhotos'

// Covers another dealer's plate or phone number on the car photos themselves.
// Nothing changes on the listing until the founder has seen each photo before
// and after, and the originals are kept.
const title = (p) => vehicleTitle(vehicleOf(p), p.name)

export default function CarPhotos() {
  const [cars, setCars] = useState(null); const [pick, setPick] = useState(null); const [error, setError] = useState('')
  useEffect(() => {
    supabase.from('products').select('id,name,page,images,status').eq('offering_type', 'vehicle').in('status', ['published', 'out_of_stock', 'draft', 'submitted']).order('created_at', { ascending: false }).limit(100)
      .then(({ data, error: e }) => { if (e) setError(e.message); setCars((data || []).filter((p) => p.images?.length)) })
  }, [])
  const changed = (images) => { setPick((p) => ({ ...p, images })); setCars((l) => l.map((x) => (x.id === pick.id ? { ...x, images } : x))) }
  return (
    <div className="vx vx-form">
      <div className="vx-form-head"><div><h1>Clean car photos</h1><p>Covers other dealers’ plates and phone numbers. You see each photo before and after, and the originals are kept.</p></div>
        <Link className="vx-btn ghost" to="/admin/vehicles">Back to vehicles</Link></div>
      {error && <p role="alert" className="vx-muted">{error}</p>}
      {pick ? <Car key={pick.id} p={pick} onBack={() => setPick(null)} onChanged={changed} /> : cars === null ? <Loading /> : !cars.length ? <p className="vx-muted">No car has photos yet.</p> : (
        <div className="vx-video-pick">{cars.map((p) => (
          <button key={p.id} type="button" onClick={() => { setPick(p); window.scrollTo(0, 0) }}><img src={p.images[0]} alt="" loading="lazy" /><strong>{title(p)}</strong><small>{p.images.length} photos</small></button>
        ))}</div>
      )}
    </div>
  )
}

function Car({ p, onBack, onChanged }) {
  const toast = useToast()
  const [made, setMade] = useState({}) // photo address → { blob, url, on }
  const [known, setKnown] = useState({})
  const [scan, setScan] = useState(null)
  const [missed, setMissed] = useState(0)
  const [hand, setHand] = useState(null)
  const [busy, setBusy] = useState('')
  const alive = useRef(true); const urls = useRef([])
  useEffect(() => { alive.current = true; cleanedPhotos(p.id).then((k) => alive.current && setKnown(k), () => {}); const all = urls.current; return () => { alive.current = false; all.forEach((u) => URL.revokeObjectURL(u)) } }, [p.id])

  const keep = async (src, canvas) => { const blob = await toJpeg(canvas); const url = URL.createObjectURL(blob); urls.current.push(url); if (alive.current) setMade((m) => ({ ...m, [src]: { blob, url, on: true } })) }
  const check = async () => {
    const list = p.images.filter((x) => !known[x] && !made[x]); let bad = 0; setMissed(0)
    try {
      const { loadPosterFont } = await import('../../lib/brandPoster'); const { coverPhoto } = await import('../../lib/showroom'); await loadPosterFont()
      for (const [n, src] of list.entries()) {
        if (!alive.current) return
        setScan({ n: n + 1, of: list.length })
        await new Promise((ok) => setTimeout(ok, 30))
        let photo
        try { photo = await openPhoto(src) } catch { bad += 1; continue }
        // No car standing in the photo (a seat, the dashboard): nothing to cover.
        const c = await coverPhoto(photo).catch(() => null)
        if (c) await keep(src, c)
      }
      if (alive.current) { setScan('done'); setMissed(bad) }
    } catch (e) { if (alive.current) { setScan(null); toast(e.message || 'The check stopped. Try again.', true) } }
  }
  const found = p.images.filter((x) => made[x]); const chosen = found.filter((x) => made[x].on)
  const save = async () => {
    try {
      const images = await putClean(p.id, chosen.map((src) => ({ src, blob: made[src].blob })), setBusy)
      setMade((m) => Object.fromEntries(Object.entries(m).filter(([k]) => !chosen.includes(k)))); onChanged(images); setKnown(await cleanedPhotos(p.id))
      toast(chosen.length === 1 ? 'The clean photo is on the listing' : `${chosen.length} clean photos are on the listing`)
    } catch (e) { toast(e.message || 'They could not be saved. Try again.', true) }
    setBusy('')
  }
  const back = async (src) => {
    setBusy('Putting it back…')
    try { onChanged(await putBack(p.id, src, known[src])); toast('The original photo is back') } catch (e) { toast(e.message, true) }
    setBusy('')
  }
  const working = scan && scan !== 'done'
  const rest = p.images.filter((x) => !made[x] && !known[x]); const clean = p.images.filter((x) => known[x])
  return (
    <div className="stack vx-clean">
      <div className="btn-row"><button type="button" className="vx-btn outline" disabled={!!busy} onClick={onBack}>← Choose another</button></div>
      <h2>{title(p)}</h2>
      {rest.length > 0 && scan !== 'done' && (
        <div><button type="button" className="vx-btn primary big" disabled={!!working || !!busy} onClick={check}>{working ? `Checking photo ${scan.n} of ${scan.of}…` : `Check ${rest.length} photo${rest.length === 1 ? '' : 's'}`}</button>
          <small className="vx-muted">A photo with a dealer’s plate takes a few seconds. Keep this page open.</small></div>
      )}
      {scan === 'done' && !found.length && <p>No dealer’s plate was found. Look through the photos below, and tap one to cover something yourself.</p>}
      {missed > 0 && <p role="alert">{missed} photo{missed === 1 ? '' : 's'} did not load. <button type="button" className="vx-btn outline" onClick={() => setScan(null)}>Check again</button></p>}

      {found.map((src) => (
        <section key={src} className={`vx-clean-pair${made[src].on ? '' : ' is-off'}`}>
          <figure><img src={src} alt="Before" /><figcaption>Before</figcaption></figure>
          <figure><img src={made[src].url} alt="After" /><figcaption>After</figcaption></figure>
          <div className="vx-clean-do">
            <label><input type="checkbox" checked={made[src].on} disabled={!!busy} onChange={(e) => { const on = e.target.checked; setMade((m) => ({ ...m, [src]: { ...m[src], on } })) }} /> Use the clean one</label>
            <button type="button" className="vx-btn outline" disabled={!!busy} onClick={() => setHand({ src, from: made[src].url })}>Cover more by hand</button>
          </div>
        </section>
      ))}
      {found.length > 0 && !working && <div className="vx-clean-save"><button type="button" className="vx-btn primary big" disabled={!!busy || !chosen.length} onClick={save}>{busy || (chosen.length ? `Put ${chosen.length} clean photo${chosen.length === 1 ? '' : 's'} on the listing` : 'Tick the ones to use')}</button></div>}

      {rest.length > 0 && !working && <div><h3>Not changed</h3><p className="vx-muted">Tap a photo to cover something yourself.</p>
        <div className="vx-photos">{rest.map((src, i) => <button key={src} type="button" className="vx-photo" disabled={!!busy} onClick={() => setHand({ src, from: src })} aria-label={`Cover something on photo ${i + 1}`}><img src={src} alt="" loading="lazy" /></button>)}</div></div>}
      {clean.length > 0 && <div><h3>Clean photos on the listing</h3>
        <div className="vx-photos">{clean.map((src) => <div key={src} className="vx-clean-on"><span className="vx-photo"><img src={src} alt="" loading="lazy" /></span><button type="button" className="vx-btn outline" disabled={!!busy || !!working} onClick={() => back(src)}>Put the original back</button></div>)}</div></div>}
      {hand && <ByHand {...hand} onClose={() => setHand(null)} onDone={async (c) => { await keep(hand.src, c); setHand(null) }} />}
    </div>
  )
}

// Draw a box round a plate or a number with a finger or the mouse.
function ByHand({ from, onClose, onDone }) {
  const [photo, setPhoto] = useState(null); const [steps, setSteps] = useState([]); const [box, setBox] = useState(null); const [error, setError] = useState(''); const [busy, setBusy] = useState(false)
  const stage = useRef(null); const start = useRef(null); const now = steps.at(-1) || photo
  useEffect(() => { let on = true; Promise.all([openPhoto(from), import('../../lib/brandPoster').then((m) => m.loadPosterFont())]).then(([c]) => on && setPhoto(c), (e) => on && setError(e.message)); return () => { on = false } }, [from])
  useEffect(() => { if (!now || !stage.current) return; stage.current.width = now.width; stage.current.height = now.height; stage.current.getContext('2d').drawImage(now, 0, 0) }, [now])
  useEffect(() => { const key = (e) => { if (e.key === 'Escape') onClose() }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key) }, [onClose])
  const spot = (e) => { const r = stage.current.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) } }
  const move = (e) => { if (!start.current) return; const a = start.current; const b = spot(e); setBox({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }) }
  const up = () => { start.current = null; setBox((b) => (b && b.w > 0.01 && b.h > 0.01 ? b : null)) }
  const cover = async (how) => { const { coverBox } = await import('../../lib/showroom'); setSteps((s) => [...s, coverBox(now, box, how)]); setBox(null) }
  return (
    <div className="vx-hand" role="dialog" aria-modal="true" aria-label="Cover by hand">
      <div className="vx-hand-in">
        <p><strong>Draw a box</strong> round the plate or the number, then choose how to cover it.</p>
        {error ? <p role="alert">{error}</p> : !now ? <Loading /> : (
          <div className="vx-hand-stage" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); start.current = spot(e); setBox(null) }} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
            <canvas ref={stage} />{box && <i style={{ left: `${box.x * 100}%`, top: `${box.y * 100}%`, width: `${box.w * 100}%`, height: `${box.h * 100}%` }} />}
          </div>
        )}
        <div className="btn-row">
          <button type="button" className="vx-btn outline" disabled={!box || busy} onClick={() => cover('plate')}>ZaMarket plate</button>
          <button type="button" className="vx-btn outline" disabled={!box || busy} onClick={() => cover('smooth')}>Smooth it out</button>
          <button type="button" className="vx-btn outline" disabled={!steps.length || busy} onClick={() => { setSteps((s) => s.slice(0, -1)); setBox(null) }}>Undo</button>
        </div>
        <div className="btn-row">
          <button type="button" className="vx-btn primary" disabled={!steps.length || busy} onClick={async () => { setBusy(true); try { await onDone(now) } catch (e) { setError(e.message); setBusy(false) } }}>Done</button>
          <button type="button" className="vx-btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
        </div>
      </div>
    </div>
  )
}
