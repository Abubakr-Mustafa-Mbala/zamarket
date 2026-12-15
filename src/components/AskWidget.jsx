// "Ask a question": a small button in the corner of every shop page. It is
// noticeable without getting in the way: one short hint, once a fortnight,
// that closes on its own. The panel asks for a WhatsApp number, a phone number
// for a text message, or an email, so the answer always reaches the person.
// Their name and contact are never shown on the site.
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAskContext } from '../lib/questions'
import Icon from '../lib/icons'

const HINT_KEY = 'zm-ask-hint'
const HINT_EVERY = 14 * 24 * 3600 * 1000
const HIDDEN_ON = ['/checkout']
// The × used to hide the button for a month; that key is cleared so the
// button comes back for anyone who closed it before.
const OLD_OFF_KEY = 'zm-ask-off'

const topicFor = (path, product) => {
  if (product) return product.car ? 'cars' : 'product'
  if (path.startsWith('/motors') || path.startsWith('/cars')) return 'cars'
  if (path.startsWith('/lunch')) return 'food'
  if (['/grow', '/apply/vendor'].some((p) => path.startsWith(p))) return 'sellers'
  if (path.startsWith('/protection')) return 'returns'
  return 'general'
}

export default function AskWidget({ raised = false }) {
  const { pathname } = useLocation()
  const product = useAskContext()
  const [open, setOpen] = useState(false)
  const [hint, setHint] = useState(false)
  const [about, setAbout] = useState(null)
  // The corner button can be put away with its small ×, for this visit only:
  // it is back after a refresh or on the next visit. Asking is still possible
  // from product pages, the cart and the Questions link in the footer.
  const [off, setOff] = useState(false)
  const putAway = () => { setOff(true); setHint(false) }
  useEffect(() => { try { localStorage.removeItem(OLD_OFF_KEY) } catch { /* private mode */ } }, [])

  // Any "Ask a question" button on the site opens this same panel.
  useEffect(() => {
    const onAsk = (e) => { setAbout(e.detail?.product || null); setHint(false); setOpen(true) }
    window.addEventListener('zm-ask', onAsk)
    return () => window.removeEventListener('zm-ask', onAsk)
  }, [])

  useEffect(() => {
    let last = 0
    try { last = Number(localStorage.getItem(HINT_KEY) || 0) } catch { /* private mode */ }
    if (off || Date.now() - last < HINT_EVERY) return
    const show = setTimeout(() => {
      setHint(true)
      try { localStorage.setItem(HINT_KEY, String(Date.now())) } catch { /* private mode */ }
    }, 20000)
    return () => clearTimeout(show)
  }, [off])
  useEffect(() => { if (!hint) return; const t = setTimeout(() => setHint(false), 12000); return () => clearTimeout(t) }, [hint])

  if (HIDDEN_ON.includes(pathname) && !open) return null
  const subject = about || product

  return (
    <div className={`ask${raised ? ' raised' : ''}`}>
      {hint && !open && (
        <div className="ask-hint" role="status">
          <button type="button" className="ask-hint-text" onClick={() => { setHint(false); setOpen(true) }}>
            <strong>Not sure about something?</strong>
            <span>Ask us. We send the answer to your WhatsApp, phone or email.</span>
          </button>
          <button type="button" className="ask-hint-x" aria-label="Close" onClick={() => setHint(false)}>×</button>
        </div>
      )}
      {!open && !off && (
        <div className="ask-fab-wrap">
          <button type="button" className="ask-fab" onClick={() => { setAbout(null); setHint(false); setOpen(true) }} aria-label="Ask a question">
            <Icon.message /><span>Ask a question</span>
          </button>
          <button type="button" className="ask-fab-x" onClick={putAway} aria-label="Hide the Ask button" title="Hide">×</button>
        </div>
      )}
      {open && <AskPanel subject={subject} topic={topicFor(pathname, subject)} page={pathname} onClose={() => setOpen(false)} />}
    </div>
  )
}

// Tap one to start from it: the questions people most often have before they
// buy, so asking feels normal and takes a second.
const IDEAS = {
  product: ['Is there a discount on this?', 'How long does delivery take?', 'Can I pay on delivery?', 'Is it still available?', 'Can I order more than one?'],
  cars: ['Can I see the car before paying?', 'Is the price negotiable?', 'Do you help with transfer of ownership?'],
  food: ['What time is lunch delivered?', 'Can I order for my office?', 'Is it halal?'],
  sellers: ['How do I start selling on ZaMarket?', 'What does it cost to sell?', 'How do I get paid?'],
  general: ['How do I pay?', 'Do you deliver to my area?', 'What do affiliates earn?', 'How does reselling work?', 'Can I return an item?'],
  returns: ['What if my order is wrong?', 'How do refunds work?'],
}

function AskPanel({ subject, topic, page, onClose }) {
  const [text, setText] = useState('')
  const [by, setBy] = useState('whatsapp')
  const [name, setName] = useState('')
  const [showName, setShowName] = useState(false)
  const [phone, setPhone] = useState('')
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')
  const [done, setDone] = useState(null)
  const box = useRef(null)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    box.current?.focus()
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const send = async (e) => {
    e.preventDefault()
    setErr(''); setBusy(true)
    const { data, error } = await supabase.rpc('ask_question', { payload: {
      question: text, reply_by: by, name, phone, email, topic, page, product_id: subject?.id || null, show_name: showName && !!name.trim(),
    } })
    setBusy(false)
    if (error) return setErr(error.message.replace(/^.*?: /, ''))
    setDone({ ref: data?.ref, by, to: by === 'email' ? email : phone })
  }

  return (
    <div className="ask-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <section className="ask-panel" role="dialog" aria-modal="true" aria-labelledby="ask-title">
        <header className="ask-head">
          <div>
            <h2 id="ask-title">{done ? 'Question sent' : 'Ask a question'}</h2>
            {!done && <p>A real person at ZaMarket reads every question.</p>}
          </div>
          <button type="button" className="ask-x" aria-label="Close" onClick={onClose}>×</button>
        </header>

        {done ? (
          <div className="ask-done">
            <p className="ask-ref">Your reference: <strong>{done.ref}</strong></p>
            <p>{done.by === 'whatsapp' ? `We will send the answer on WhatsApp to ${done.to}, with this reference so you know it is us.`
              : done.by === 'sms' ? `We will text the answer to ${done.to}, with this reference so you know it is us.`
              : `We will email the answer to ${done.to}, with this reference.`}</p>
            <div className="ask-actions">
              <button type="button" className="btn" onClick={() => { setDone(null); setText('') }}>Ask another</button>
              <Link className="btn primary" to="/questions" onClick={onClose}>Answered questions</Link>
            </div>
          </div>
        ) : (
          <form className="ask-form" onSubmit={send}>
            {subject?.name && <p className="ask-about">About: <strong>{subject.name}</strong></p>}
            {!text && (
              <div className="ask-ideas" aria-label="Common questions">
                {(IDEAS[topic] || IDEAS.general).slice(0, 4).map((idea) => <button type="button" key={idea} onClick={() => { setText(idea); box.current?.focus() }}>{idea}</button>)}
              </div>
            )}
            <label className="ask-field">
              <span>Your question</span>
              <textarea ref={box} rows={4} required minLength={8} maxLength={800} value={text} onChange={(e) => setText(e.target.value)}
                placeholder={subject ? 'e.g. Is it still available? Can I see it before paying?' : 'e.g. Do you deliver to Chilanga? How do I pay?'} />
            </label>

            <fieldset className="ask-by">
              <legend>How should we send you the answer?</legend>
              <div className="ask-seg">
                {[['whatsapp', 'WhatsApp'], ['sms', 'Text message'], ['email', 'Email']].map(([k, l]) => (
                  <button type="button" key={k} className={by === k ? 'on' : ''} aria-pressed={by === k} onClick={() => setBy(k)}>{l}</button>
                ))}
              </div>
            </fieldset>

            {(
              <div className="ask-two">
                <label className="ask-field"><span>Name <i>(optional)</i></span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" placeholder="First name" /></label>
                {by !== 'email'
                  ? <label className="ask-field"><span>{by === 'sms' ? 'Phone number' : 'WhatsApp number'}</span><input required type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" placeholder="0977 123 456" /></label>
                  : <label className="ask-field"><span>Email</span><input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@example.com" /></label>}
              </div>
            )}

            <label className="ask-check">
              <input type="checkbox" checked={showName && !!name.trim()} disabled={!name.trim()} onChange={(e) => setShowName(e.target.checked)} />
              <span>{name.trim() ? `If you publish my question, you can show my first name (${name.trim().split(/\s+/)[0]})` : 'Add your name above if you would like it shown when the question is published'}</span>
            </label>
            <p className="ask-privacy">
              Your number or email is only used to send you the answer and is never shown on the site. If we publish your question to help others, it is anonymous unless you tick the box above.
            </p>
            {err && <p className="ask-err" role="alert">{err}</p>}
            <button type="submit" className="btn primary ask-send" disabled={busy || text.trim().length < 8}>{busy ? 'Sending…' : 'Send question'}</button>
          </form>
        )}
      </section>
    </div>
  )
}
