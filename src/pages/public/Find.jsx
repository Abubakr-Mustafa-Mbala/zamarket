import { useEffect, useMemo, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useToast } from '../../components/ui'
import { useSeo } from '../../lib/seo'
import { useSentBy } from '../../lib/cart'
import { track } from '../../lib/traffic'
import { MAKES, BODY_TYPES, FUELS, TRANSMISSIONS, TOWNS } from '../../lib/vehicle'
import { prettyPhone } from '../../lib/phone'
import { sized } from '../../lib/img'

// Find my car / Find my product.
// The buyer says what they want. What already matches is shown at once; the
// rest is kept, and every car or product published afterwards is checked
// against it, so the team (and the buyer, by email if they gave one) hears the
// moment a match is listed. Contact is only ever about this request.
const thisYear = new Date().getFullYear()
const YEARS = Array.from({ length: 18 }, (_, i) => thisYear - 1 - i)
const WHEN = [['now', 'Now'], ['month', 'This month'], ['quarter', 'In 3 months'], ['looking', 'Just looking']]
const kwacha = (n) => `K${Number(n || 0).toLocaleString('en-ZM', { maximumFractionDigits: 0 })}`
const digits = (s) => String(s || '').replace(/[^0-9]/g, '')

export default function FindPage() {
  const { kind: kindParam } = useParams()
  const [sp] = useSearchParams()
  const toast = useToast()
  const sentBy = useSentBy()
  const [kind, setKind] = useState(kindParam === 'product' ? 'product' : 'car')
  const [f, setF] = useState(() => ({
    make: sp.get('make') || '', model: sp.get('model') || '', body: sp.get('body') || '',
    budget: digits(sp.get('budget')), year_min: sp.get('year') || '', fuel: sp.get('fuel') || '', transmission: sp.get('gear') || '',
    location: '', wants: sp.get('q') || '', timeframe: '', name: '', phone: '', email: '',
  }))
  const [more, setMore] = useState(Boolean(sp.get('fuel') || sp.get('gear')))
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(null)
  useEffect(() => { if (kindParam === 'product' || kindParam === 'car') setKind(kindParam) }, [kindParam])
  useSeo(kind === 'car'
    ? { title: 'Find my car: tell us the car you want | ZaMarket Motors', description: 'Looking for a car in Zambia? Tell us the make, model and budget. See what matches now, and we tell you the moment a matching car is listed.' }
    : { title: 'Find my product: tell us what you are looking for | ZaMarket', description: 'Can’t find it on ZaMarket? Tell us what you want and your budget. See what matches now, and we tell you when it comes in.' })
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }))
  const pick = (k, v) => setF((x) => ({ ...x, [k]: x[k] === v ? '' : v }))
  const budgetShown = useMemo(() => (f.budget ? Number(f.budget).toLocaleString('en-ZM') : ''), [f.budget])

  const send = async (e) => {
    e.preventDefault()
    setBusy(true)
    const payload = { kind, ...f, budget: f.budget || null, ref: sentBy || null, landing: (typeof document !== 'undefined' && document.referrer ? document.referrer : '').slice(0, 200) }
    if (kind === 'product') { delete payload.make; delete payload.model; delete payload.body; delete payload.year_min; delete payload.fuel; delete payload.transmission }
    const { data, error } = await supabase.rpc('submit_buyer_request', { payload })
    setBusy(false)
    if (error) return toast(/function .* does not exist|Could not find the function/i.test(error.message) ? 'This form is not switched on yet. Please message us on WhatsApp.' : error.message, true)
    track('enquiry', { path: kind === 'car' ? '/find/car' : '/find/product' })   // counts as an enquiry in Visitors & Traffic
    setDone(data)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  if (done) {
    const matches = done.matches || []
    return (
      <div className="fm">
        <div className="fm-head">
          <h1>{matches.length ? 'Good news: these match now' : 'We have your request'}</h1>
          <p>Ref <b>{done.reference}</b>. {matches.length
            ? <>Have a look below. We also keep your request, so if something closer comes in, we tell you.</>
            : <>Nothing listed matches yet. The moment {kind === 'car' ? 'a car like this' : 'something like this'} is listed, we will message you on WhatsApp at {prettyPhone(f.phone)}{f.email ? ' and email you' : ''}.</>}
          </p>
        </div>
        {matches.length > 0 && (
          <div className="fm-matches">
            {matches.map((m) => (
              <Link key={m.slug} to={`/p/${m.slug}`} className="fm-match">
                {m.image ? <img src={sized(m.image)} alt="" loading="lazy" /> : <span className="fm-noimg" aria-hidden="true" />}
                <span className="fm-match-body">
                  <b>{m.name}</b>
                  {m.possible && <small>Possible match · check your requirements</small>}
                  <span className="fm-price">{kwacha(m.price)}{m.over ? <em> · {kwacha(m.over)} over your budget</em> : null}</span>
                  <small>{(m.reasons || []).filter((r) => !/^K[0-9]/.test(r)).join(' · ')}</small>
                </span>
              </Link>
            ))}
          </div>
        )}
        <p className="tiny muted">We only contact you about this request. Every email has a link to stop, or just reply "stop" on WhatsApp.</p>
        <div className="fm-actions"><Link to={kind === 'car' ? '/motors' : '/'} className="btn">{kind === 'car' ? 'See all vehicles' : 'Back to the shop'}</Link>
          <button type="button" className="btn ghost" onClick={() => setDone(null)}>Ask for something else</button></div>
      </div>
    )
  }

  return (
    <div className="fm">
      <div className="fm-head">
        <h1>{kind === 'car' ? 'Find my car' : 'Find my product'}</h1>
        <p>{kind === 'car'
          ? 'Tell us the car you want and your budget. You see what matches now, and we tell you the moment a matching car is listed.'
          : 'Can’t find it? Tell us what you want. You see what matches now, and we tell you when it comes in.'}</p>
        <div className="sr-kinds fm-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={kind === 'car'} className={kind === 'car' ? 'on' : ''} onClick={() => setKind('car')}>A car</button>
          <button type="button" role="tab" aria-selected={kind === 'product'} className={kind === 'product' ? 'on' : ''} onClick={() => setKind('product')}>Something else</button>
        </div>
      </div>
      <form className="stack sr-form fm-form" onSubmit={send}>
        {kind === 'car' ? (
          <>
            <div className="sr-two">
              <label><span>Make</span>
                <select className="input" value={f.make} onChange={set('make')}><option value="">Any make</option>{MAKES.map((m) => <option key={m} value={m}>{m}</option>)}</select>
              </label>
              <label><span>Model (optional)</span><input className="input" maxLength={60} value={f.model} onChange={set('model')} placeholder="e.g. Fortuner, Hilux, Vitz" /></label>
            </div>
            <div><span className="small muted">Type</span>
              <div className="sr-kinds">{BODY_TYPES.slice(0, 7).map((b) => <button key={b} type="button" className={f.body === b ? 'on' : ''} onClick={() => pick('body', b)}>{b}</button>)}</div>
            </div>
            <div className="sr-two">
              <label><span>Budget, up to (K)</span><input className="input" inputMode="numeric" value={budgetShown} onChange={(e) => setF((x) => ({ ...x, budget: digits(e.target.value).slice(0, 9) }))} placeholder="e.g. 250,000" /></label>
              <label><span>Year, from</span>
                <select className="input" value={f.year_min} onChange={set('year_min')}><option value="">Any year</option>{YEARS.map((y) => <option key={y} value={y}>{y} or newer</option>)}</select>
              </label>
            </div>
            {more ? (
              <div className="sr-two">
                <label><span>Gearbox</span><select className="input" value={f.transmission} onChange={set('transmission')}><option value="">Any</option>{TRANSMISSIONS.map((t) => <option key={t}>{t}</option>)}</select></label>
                <label><span>Fuel</span><select className="input" value={f.fuel} onChange={set('fuel')}><option value="">Any</option>{FUELS.map((t) => <option key={t}>{t}</option>)}</select></label>
                <label><span>Town</span><select className="input" value={f.location} onChange={set('location')}><option value="">Anywhere</option>{TOWNS.map((t) => <option key={t}>{t}</option>)}</select></label>
              </div>
            ) : <button type="button" className="fm-more" onClick={() => setMore(true)}>+ Gearbox, fuel, town</button>}
          </>
        ) : (
          <>
            <label><span>What are you looking for?</span><textarea className="input" rows={3} maxLength={400} required value={f.wants} onChange={set('wants')} placeholder="e.g. a solar lamp that charges phones, size 42 black work shoes, a birthday cake for 30 people" /></label>
            <label><span>Budget, up to (K, optional)</span><input className="input" inputMode="numeric" value={budgetShown} onChange={(e) => setF((x) => ({ ...x, budget: digits(e.target.value).slice(0, 9) }))} placeholder="e.g. 500" /></label>
          </>
        )}
        <div><span className="small muted">When are you buying?</span>
          <div className="sr-kinds">{WHEN.map(([k, l]) => <button key={k} type="button" className={f.timeframe === k ? 'on' : ''} onClick={() => pick('timeframe', k)}>{l}</button>)}</div>
        </div>
        <div className="sr-two">
          <label><span>Your name</span><input className="input" required maxLength={80} value={f.name} onChange={set('name')} autoComplete="name" /></label>
          <label><span>WhatsApp number</span><input className="input" required inputMode="tel" maxLength={20} value={f.phone} onChange={set('phone')} placeholder="0977 123 456" autoComplete="tel" /></label>
        </div>
        <label><span>Email (optional, to get an email the moment it is listed)</span><input className="input" type="email" maxLength={120} value={f.email} onChange={set('email')} autoComplete="email" /></label>
        <button className="btn primary" disabled={busy}>{busy ? 'Looking…' : kind === 'car' ? 'Find my car' : 'Find it for me'}</button>
        <p className="tiny muted">We use your number only to tell you about this request. No adverts, and you can stop any time. A request is not an order: nothing is booked or paid.</p>
      </form>
    </div>
  )
}

// The "stop" link from an email. A button (not on page load), so an email
// scanner opening the link does not stop it by accident.
export function FindStop() {
  const { code } = useParams()
  const [state, setState] = useState('ask')
  useSeo({ title: 'Stop messages about your request | ZaMarket', noIndex: true })
  const stop = async () => {
    setState('busy')
    const { data, error } = await supabase.rpc('stop_buyer_request', { p_code: code })
    setState(error ? 'error' : data ? 'done' : 'missing')
  }
  return (
    <div className="fm">
      <div className="fm-head">
        {state === 'done' ? <><h1>Done</h1><p>We won’t message you about this request again. Thank you for telling us.</p></>
          : state === 'missing' ? <><h1>We couldn’t find that request</h1><p>It may already be closed. If messages continue, reply “stop” on WhatsApp.</p></>
            : <><h1>Stop messages about your request?</h1><p>We will close your request and stop telling you about matches.</p>
              {state === 'error' && <p role="alert">That didn’t work. Please try again.</p>}
              <button type="button" className="btn primary" disabled={state === 'busy'} onClick={stop}>{state === 'busy' ? 'Stopping…' : 'Yes, stop'}</button></>}
        <p><Link to="/">Back to ZaMarket</Link></p>
      </div>
    </div>
  )
}
