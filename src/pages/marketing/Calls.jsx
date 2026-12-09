// Today's calls: the businesses the machine found, with a public phone
// number, in the order worth ringing. Tap to call, then one tap to record what
// happened. "Call back" and "Interested" bring them back on the right day;
// "Do not call" is kept for good. The person makes every call.
import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { Loading, Empty, useToast } from '../../components/ui'
import { waNumber } from '../../lib/phone'

const GOAL = 40
const OUTCOMES = [
  ['no_answer', 'No answer'],
  ['call_back', 'Call back'],
  ['interested', 'Interested'],
  ['ordered', 'Ordered'],
  ['not_interested', 'Not interested'],
  ['wrong_number', 'Wrong number'],
  ['do_not_call', 'Do not call'],
]
const WORD = Object.fromEntries(OUTCOMES)

// What to say, for the lunch offer. Plain, polite, never pushy; no claims we
// cannot back up. Edit freely: it is a guide, not a script to read aloud.
function Script({ offer }) {
  if (offer && offer !== 'lunch') {
    return (
      <ol className="calls-script">
        <li><b>Greet:</b> "Hi, good morning. My name is Abubakr, from ZaMarket here in Lusaka."</li>
        <li><b>Find the right person:</b> "Who looks after buying for the business?"</li>
        <li><b>Purpose:</b> say in one sentence what you can do for them, then ask how they handle it today.</li>
        <li><b>Next step:</b> offer one small, easy thing (a visit, a sample, a price list on WhatsApp).</li>
      </ol>
    )
  }
  return (
    <ol className="calls-script">
      <li><b>Greet:</b> "Hi, good morning. My name is Abubakr, from ZaMarket here in Lusaka. I'm calling about staff lunch."</li>
      <li><b>Find the right person:</b> "Who looks after lunch or staff welfare at your office?" If it's someone else, ask for their name and the best time to call.</li>
      <li><b>Purpose:</b> "We deliver homemade lunch to offices in Lusaka, Monday to Thursday. How does lunch work for your team at the moment?" Then listen.</li>
      <li><b>Dig a little:</b> "How do people find going out or ordering every day?" Let them tell you the problem in their words.</li>
      <li><b>Offer:</b> "Would it help if we brought a free tasting for three to five of your team one day this week, so they can judge for themselves?"</li>
      <li><b>Close the call:</b> agree a day, take a WhatsApp number, thank them. Tap <i>Interested</i> and set the day.</li>
    </ol>
  )
}

function Call({ c, onDone }) {
  const toast = useToast()
  const [note, setNote] = useState('')
  const [when, setWhen] = useState('')
  const [busy, setBusy] = useState('')
  const tel = String(c.phone || '').replace(/[^\d+]/g, '')
  const wa = waNumber(c.phone)
  const log = async (outcome) => {
    setBusy(outcome)
    const { error } = await supabase.rpc('log_call', { p_id: c.id, p_outcome: outcome, p_note: note.trim() || null, p_call_on: when || null })
    setBusy('')
    if (error) return toast(error.message)
    toast(`${c.name}: ${WORD[outcome]}`)
    onDone(c.id, outcome)
  }
  return (
    <article className="card calls-card">
      <div className="calls-top">
        <div>
          <h3>{c.name}</h3>
          <p className="muted small">{[c.industry, c.area].filter(Boolean).join(' · ')}{c.due ? ' · due today' : ''}{c.calls ? ` · called ${c.calls}×` : ''}</p>
        </div>
        <span className={`calls-tier t${c.tier}`}>Tier {c.tier}</span>
      </div>
      {c.why && <p className="small">{c.why}</p>}
      {c.people?.length > 0 && <p className="small"><b>Ask for:</b> {c.people.map((p) => `${p.name} (${p.role})`).join(', ')}</p>}
      {c.last_note && <p className="small muted">Last time: {c.last_note.replace(/^([a-z_]+)/, (m) => WORD[m] || m)}</p>}
      <div className="calls-actions">
        <a className="btn primary" href={`tel:${tel}`}>Call {c.phone}</a>
        {wa && <a className="btn" href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">WhatsApp</a>}
        {c.website && <a className="btn" href={c.website} target="_blank" rel="noreferrer">Website</a>}
      </div>
      <div className="calls-log">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note: who you spoke to, what they said" />
        <label className="small muted">Next call <input type="date" value={when} onChange={(e) => setWhen(e.target.value)} /></label>
      </div>
      <div className="calls-outcomes">
        {OUTCOMES.map(([k, l]) => <button key={k} type="button" className={`btn sm ${k === 'interested' || k === 'ordered' ? 'good' : ''}`} disabled={!!busy} onClick={() => log(k)}>{busy === k ? '…' : l}</button>)}
      </div>
    </article>
  )
}

export default function Calls() {
  const [gone, setGone] = useState([])
  const [extra, setExtra] = useState({})
  const { data, error, loading, reload } = useData(async () => {
    const { data: d, error: e } = await supabase.rpc('call_list_today', { p_limit: GOAL })
    if (e) throw new Error(/call_list_today/.test(e.message) ? 'Run SQL 70 in Supabase to switch on Today\'s calls.' : e.message)
    return d
  }, [])
  if (loading && !data) return <Loading />
  if (error) return <Empty title="Today's calls is not ready">{error}</Empty>
  const done = { ...(data?.done || {}) }
  Object.entries(extra).forEach(([k, n]) => { done[k] = (done[k] || 0) + n })
  const made = Object.values(done).reduce((a, b) => a + b, 0)
  const list = (data?.calls || []).filter((c) => !gone.includes(c.id))
  const finished = (id, outcome) => { setGone((g) => [...g, id]); setExtra((x) => ({ ...x, [outcome]: (x[outcome] || 0) + 1 })) }
  const offer = list[0]?.offer || 'lunch'
  return (
    <div className="stack calls">
      <div className="card calls-head">
        <p className="muted small" style={{ margin: 0, maxWidth: 560 }}>You make every call; one tap records it. Call backs and interested people come back on the right day.</p>
        <div className="calls-score">
          <b>{made}</b><span>of {GOAL} calls</span>
          <small>{(done.interested || 0) + (done.ordered || 0)} interested or ordered</small>
        </div>
      </div>
      <details className="card">
        <summary><b>What to say</b></summary>
        <Script offer={offer} />
      </details>
      {list.length === 0
        ? <Empty title={made ? 'All done for today' : 'Nobody to call yet'}>{made ? 'Well done. Tomorrow\'s list is ready in the morning.' : 'The machine has not found businesses with a public phone number yet. Add some in Business accounts, or check that ABM is running.'} <button type="button" className="btn sm" onClick={reload}>Check again</button></Empty>
        : list.map((c) => <Call key={c.id} c={c} onDone={finished} />)}
    </div>
  )
}
