// "Ask a question": a small button in the corner of every shop page. It is
// noticeable without getting in the way: one short hint, once a fortnight,
// that closes on its own. The panel lets someone ask anonymously, or leave an
// email or WhatsApp number so the answer comes back to them. Their name and
// contact are never shown on the site.
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAskContext } from '../lib/questions'
import Icon from '../lib/icons'

const HINT_KEY = 'zm-ask-hint'
const HINT_EVERY = 14 * 24 * 3600 * 1000
const HIDDEN_ON = ['/checkout']
const OFF_KEY = 'zm-ask-off'
const OFF_FOR = 30 * 24 * 3600 * 1000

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
  // The corner button can be put away with its small ×. It stays away for a
  // month; asking is still possible from product pages, the cart and the
  // Questions link in the footer.
  const [off, setOff] = useState(() => { try { return Date.now() - Number(localStorage.getItem(OFF_KEY) || 0) < OFF_FOR } catch { return false } })
  const putAway = () => { setOff(true); setHint(false); try { localStorage.setItem(OFF_KEY, String(Date.now())) } catch { /* private mode */ } }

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
            <span>Ask us. You can stay anonymous.</span>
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
      question: text, reply_by: by, name, phone, email, topic, page, product_id: subject?.id || null,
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
              : done.by === 'email' ? `We will email the answer to ${done.to}, with this reference.`
              : 'If it helps others too, we will answer it on our Questions page. Your name is never shown.'}</p>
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
                {[['whatsapp', 'WhatsApp'], ['email', 'Email'], ['none', 'Stay anonymous']].map(([k, l]) => (
                  <button type="button" key={k} className={by === k ? 'on' : ''} aria-pressed={by === k} onClick={() => setBy(k)}>{l}</button>
                ))}
              </div>
            </fieldset>

            {by !== 'none' && (
              <div className="ask-two">
                <label className="ask-field"><span>Name <i>(optional)</i></span><input value={name} onChange={(e) => setName(e.target.value)} autoComplete="given-name" placeholder="First name" /></label>
                {by === 'whatsapp'
                  ? <label className="ask-field"><span>WhatsApp number</span><input required type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="tel" placeholder="0977 123 456" /></label>
                  : <label className="ask-field"><span>Email</span><input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" placeholder="you@example.com" /></label>}
              </div>
            )}

            <p className="ask-privacy">
              {by === 'none'
                ? 'We do not ask who you are. Useful questions are answered on our Questions page.'
                : 'Your name and number or email are only used to send you the answer. They are never shown on the site.'}
            </p>
            {err && <p className="ask-err" role="alert">{err}</p>}
            <button type="submit" className="btn primary ask-send" disabled={busy || text.trim().length < 8}>{busy ? 'Sending…' : 'Send question'}</button>
          </form>
        )}
      </section>
    </div>
  )
}
