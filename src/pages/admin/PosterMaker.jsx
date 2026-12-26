import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { money } from '../../lib/format'
import { Loading, useToast } from '../../components/ui'
import { GivenList } from '../../components/GiveToAffiliates'
import { vehicleOf, vehicleTitle, factLine } from '../../lib/vehicle'
import { STYLES, W, H, TOP, drawPoster, drawStrip, handOver, headIdeas, loadPosterFont, ownLink, ownPoster, priceWords } from '../../lib/brandPoster'
import { cropTo, liftProduct, loadPhoto, wholePhoto } from '../../lib/cutOut'
import { coverCut, coverPhoto } from '../../lib/showroom'
import { givePoster, LINK_MARK } from '../../lib/shareKit'

// Posters for affiliates: pick a listing, choose the words, and put it in the
// academy. Each affiliate downloads it there with their own link and QR code.
const KINDS = [['product', 'Products and food'], ['vehicle', 'Cars']]
const isFood = (p) => /food|cake|lunch|meal|snack|drink|bak/i.test(p.category || '')
const isWear = (p) => /fashion|cloth|wear/i.test(p.category || '')
const ctaFor = (p, car) => (car ? 'Ask about this car' : isFood(p) ? 'Order yours now' : 'Tap to order')

export default function PosterMaker() {
  const [kind, setKind] = useState('product')
  const [items, setItems] = useState(null)
  const [pick, setPick] = useState(null)
  const [tick, setTick] = useState(0)
  const toast = useToast()
  useEffect(() => {
    let on = true; setItems(null)
    let q = supabase.from('public_products').select('*').eq('status', 'published').order('created_at', { ascending: false }).limit(80)
    q = kind === 'vehicle' ? q.eq('offering_type', 'vehicle') : q.neq('offering_type', 'vehicle')
    q.then(({ data }) => { if (on) setItems((data || []).filter((p) => (p.images || []).length)) }, () => { if (on) setItems([]) })
    return () => { on = false }
  }, [kind])
  const name = (p) => (p.offering_type === 'vehicle' ? vehicleTitle(vehicleOf(p), p.name) : p.name)
  return (
    <div className="vx vx-form vx-posters">
      <div className="vx-form-head"><div><h1>Poster maker</h1><p>Pick a listing, choose the words, and put it in the academy. Every affiliate downloads it with their own link and QR code.</p></div>
        <Link className="vx-btn outline" to="/admin/videos">Video maker</Link></div>
      {pick ? <Maker key={pick.id} p={pick} name={name(pick)} toast={toast} onBack={() => setPick(null)} onDone={() => { setTick((n) => n + 1); setPick(null); window.scrollTo(0, 0) }} /> : (
        <>
          <GivenList kind="poster" toast={toast} tick={tick} />
          <div className="vx-tabs">{KINDS.map(([k, l]) => <button key={k} type="button" className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{l}</button>)}</div>
          {items === null ? <Loading /> : !items.length ? <p className="vx-muted">Nothing live here yet.</p> : (
            <div className="vx-video-pick">{items.map((p) => (
              <button key={p.id} type="button" onClick={() => { setPick(p); window.scrollTo(0, 0) }}><img src={p.images[0]} alt="" loading="lazy" /><strong>{name(p)}</strong><small>{money(p.price, { whole: true })}</small></button>
            ))}</div>
          )}
        </>
      )}
    </div>
  )
}

function Maker({ p, name, toast, onBack, onDone }) {
  const car = p.offering_type === 'vehicle'
  const v = useMemo(() => (car ? vehicleOf(p) : null), [p, car])
  const ideas = useMemo(() => headIdeas(p.name, v), [p, v])
  const words = useMemo(() => priceWords(p, money), [p])
  const [style, setStyle] = useState(car ? 'dark' : isFood(p) ? 'photo' : 'light')
  const [black, setBlack] = useState(false)
  const [head, setHead] = useState(ideas[0] || '')
  const [sub, setSub] = useState(car ? '' : name)
  const [facts, setFacts] = useState(car ? `${[v.year, v.model, v.variant].filter(Boolean).join(' ') || name}\n${factLine({ ...v, year: '' }, 3).replaceAll(' · ', ', ')}` : '')
  const [cta, setCta] = useState(ctaFor(p, car))
  const [caption, setCaption] = useState(`${head || name}\n\n${name}, ${words.price}${words.save ? ` (${words.save.toLowerCase()})` : ''}.\n\nSee it: ${LINK_MARK}\n\n#ZaMarket #Lusaka #Zambia`)
  const [at, setAt] = useState(0)
  const [crop, setCrop] = useState(null)
  const [photo, setPhoto] = useState(null)
  const [subject, setSubject] = useState(null)
  const [stage, setStage] = useState('')
  const [bad, setBad] = useState('')
  const [sending, setSending] = useState('')
  const [fontOk, setFontOk] = useState(false)
  const canvas = useRef(null)
  const full = style === 'photo'; const dark = style === 'dark'
  const night = black && !full; const onBlack = dark || night; const lightStrip = dark && !night

  useEffect(() => { let on = true; loadPosterFont().then(() => on && setFontOk(true), () => on && setBad('The poster lettering did not load. Refresh the page.')); return () => { on = false } }, [])
  useEffect(() => { let on = true; setPhoto(null); setBad(''); loadPhoto(p.images[at]).then((c) => on && setPhoto(c), (e) => on && setBad(e.message)); return () => { on = false } }, [p, at])
  useEffect(() => {
    if (!photo) { setSubject(null); return undefined }
    let on = true; setBad('')
    // On a car, another dealer's plate or phone number is always covered.
    if (full && !car) { setSubject(wholePhoto(photo, crop)); return undefined }
    setSubject(null); setStage('Preparing the photo…')
    const t = setTimeout(() => {
      const say = (s) => on && setStage(s)
      const job = full ? coverPhoto(photo, say).catch(() => null).then((c) => wholePhoto(c || photo, crop))
        : liftProduct(photo, { crop, dark: onBlack, onStage: say }).then((s) => { if (car) coverCut(cropTo(photo, crop), s); return s })
      job.then((s) => { if (on) setSubject(s) }, (e) => { if (on) setBad(e.message) }).finally(() => { if (on) setStage('') })
    }, 60)
    return () => { on = false; clearTimeout(t); setStage('') }
  }, [photo, crop, full, onBlack, car])
  const d = useMemo(() => ({ style, night, head, sub, facts, ...words }), [style, night, head, sub, facts, words])
  useEffect(() => {
    if (!canvas.current || !fontOk) return
    const c = canvas.current.getContext('2d'); drawPoster(c, d, subject); drawStrip(c, { cta: cta || ' ', light: lightStrip, night })
  }, [d, subject, cta, lightStrip, night, fontOk])

  const send = async () => {
    if (head.trim().length < 2) return toast('Write the big words first', true)
    if (!cta.trim()) return toast('Write the call to action first', true)
    setSending('Sending it…')
    try {
      const o = document.createElement('canvas'); o.width = W; o.height = TOP; drawPoster(o.getContext('2d'), d, subject)
      const blob = await new Promise((ok) => o.toBlob(ok, 'image/jpeg', 0.92))
      await givePoster(blob, { title: name, caption, cta, slug: p.slug || p.id, car, price: p.price, light: lightStrip, night })
      toast('It is in the academy now'); onDone(); return
    } catch (e) { toast(e.message || 'It could not be sent. Try again.', true) }
    setSending('')
  }
  // Our own copy, with ZaMarket's link: nothing goes to the academy.
  const keep = async () => {
    if (head.trim().length < 2) return toast('Write the big words first', true)
    if (!cta.trim()) return toast('Write the call to action first', true)
    setSending('Making our copy…')
    try {
      const o = document.createElement('canvas'); o.width = W; o.height = TOP; drawPoster(o.getContext('2d'), d, subject)
      const how = await handOver(await ownPoster(o, { cta: cta.trim(), link: ownLink(p.slug || p.id, car), light: lightStrip, night }), name)
      if (how === 'saved') toast('Saved, with our own link and QR code')
    } catch (e) { toast(e.message || 'It could not be saved. Try again.', true) }
    setSending('')
  }
  const copyWords = async () => { try { await navigator.clipboard.writeText(caption.split(LINK_MARK).join(ownLink(p.slug || p.id, car))); toast('Caption copied, with our link') } catch { toast('It could not be copied', true) } }
  const lines = full || !car
  return (
    <div className="vx-video-work vx-poster-work">
      <div className="vx-poster-stage"><canvas ref={canvas} width={W} height={H} aria-label="Preview of the poster" />{(stage || (!subject && !bad)) && <span role="status">{stage || 'Getting the photo…'}</span>}</div>
      <div className="vx-video-side">
        <button type="button" className="vx-btn ghost" onClick={onBack} disabled={!!sending}>← Choose another</button>
        <h2>{name}</h2>
        <div className="vx-tabs">{STYLES.map(([k, l]) => <button key={k} type="button" className={style === k ? 'on' : ''} disabled={!!sending} onClick={() => setStyle(k)}>{l}</button>)}</div>
        {!full && <div className="vx-give"><b>{dark ? 'Bottom strip' : 'Background'}</b><div className="vx-tabs">{[[false, 'White'], [true, 'Black']].map(([k, l]) => <button key={l} type="button" className={black === k ? 'on' : ''} aria-pressed={black === k} disabled={!!sending} onClick={() => setBlack(k)}>{l}</button>)}</div></div>}
        {bad && <p className="vx-ai-note" role="alert">{bad}</p>}
        <label className="vx-give"><b>The big words</b><textarea rows={2} maxLength={48} value={head} onChange={(e) => setHead(e.target.value)} placeholder="Short. Five words or fewer." /></label>
        {ideas.length > 0 && <div className="vx-poster-ideas">{ideas.map((x) => <button key={x} type="button" className={x === head ? 'on' : ''} onClick={() => setHead(x)}>{x}</button>)}</div>}
        {lines && !dark && <label className="vx-give"><b>The small words</b><textarea rows={3} maxLength={120} value={sub} onChange={(e) => setSub(e.target.value)} /><small className="vx-muted">Only what the listing says. Start a new line where you want one.</small></label>}
        {dark && <label className="vx-give"><b>The details next to the price</b><textarea rows={2} maxLength={90} value={facts} onChange={(e) => setFacts(e.target.value)} /></label>}
        <label className="vx-give"><b>Call to action</b><input value={cta} maxLength={40} onChange={(e) => setCta(e.target.value)} /><small className="vx-muted">Each affiliate can change it on their own copy.</small></label>
        <div className="vx-give"><b>Photo</b>
          {p.images.length > 1 && <div className="vx-poster-photos">{p.images.slice(0, 24).map((u, i) => <button key={u} type="button" className={i === at ? 'on' : ''} aria-label={`Photo ${i + 1}`} onClick={() => { setAt(i); setCrop(null) }}><img src={u} alt="" loading="lazy" /></button>)}</div>}
          <CropBox src={p.images[at]} value={crop} onChange={setCrop} />
          <small className="vx-muted">{full ? 'To use only a part, draw a box around it.' : 'If the wrong thing is cut out, draw a box around the product. Glass comes out best from a photo on white.'} Photos without people only.{isWear(p) ? ' Clothes: use a photo where nobody is wearing them.' : ''}</small>
          {crop && <button type="button" className="vx-btn outline" onClick={() => setCrop(null)}>Use the whole photo</button>}
        </div>
        <label className="vx-give"><b>Caption</b><textarea rows={6} maxLength={2800} value={caption} onChange={(e) => setCaption(e.target.value)} /><small className="vx-muted">{LINK_MARK} becomes each affiliate’s own link.</small></label>
        <button type="button" className="vx-btn primary big" disabled={!subject || !!stage || !!sending || !fontOk} onClick={send}>{sending || 'Put it in the academy'}</button>
        <button type="button" className="vx-btn outline" disabled={!subject || !!stage || !!sending || !fontOk} onClick={keep}>Download with our link</button>
        <button type="button" className="vx-btn outline" onClick={copyWords}>Copy the caption with our link</button>
        <small className="vx-muted">Our copy opens {ownLink(p.slug || p.id, car).replace('https://', '')}. It is for ZaMarket’s own pages and does not go to the academy.</small>
        <small className="vx-muted">If the price changes later, the poster leaves the academy by itself, so nobody shares an old price.</small>
      </div>
    </div>
  )
}

// Draw a box on the photo with a finger or the mouse. Values are 0 to 1.
function CropBox({ src, value, onChange }) {
  const box = useRef(null); const from = useRef(null); const [live, setLive] = useState(null)
  const spot = (e) => { const r = box.current.getBoundingClientRect(); return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) } }
  const make = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) })
  const end = () => { if (live && live.w > 0.08 && live.h > 0.08) onChange(live); from.current = null; setLive(null) }
  const r = live || value
  return (
    <div className="vx-poster-crop" ref={box} onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); from.current = spot(e) }} onPointerMove={(e) => { if (from.current) setLive(make(from.current, spot(e))) }} onPointerUp={end} onPointerCancel={() => { from.current = null; setLive(null) }}>
      <img src={src} alt="The photo being used" draggable="false" />
      {r && <i style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} />}
    </div>
  )
}
