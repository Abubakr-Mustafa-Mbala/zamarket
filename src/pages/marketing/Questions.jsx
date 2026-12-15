// Questions inbox: what people asked from the site. You choose which to
// answer and which to publish; nothing is answered or published by itself.
// The person's name and contact are only here, for sending them the answer.
import { useState } from 'react'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { Loading, Empty, useToast } from '../../components/ui'
import { TOPICS, topicName, answerMessage, waLink, smsLink, questionUrl } from '../../lib/questions'

const VIEWS = [['new', 'New'], ['answered', 'Answered'], ['published', 'Published'], ['hidden', 'Hidden']]
const when = (t) => new Date(t).toLocaleString('en-ZM', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

async function notifySearch(slug) {
  try {
    const token = (await supabase.auth.getSession()).data?.session?.access_token
    if (!token) return
    await fetch('/.netlify/functions/indexnow', {
      method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ path: `/questions/${slug}` }), signal: AbortSignal.timeout(5000),
    })
  } catch { /* Google still finds it through the sitemap */ }
}

function Question({ q, onChange }) {
  const toast = useToast()
  const [pub, setPub] = useState(q.public_question || q.asked)
  const [answer, setAnswer] = useState(q.answer || '')
  const [topic, setTopic] = useState(q.topic)
  const [video, setVideo] = useState(q.video_url || '')
  const [busy, setBusy] = useState('')

  const save = async (publish) => {
    setBusy(publish ? 'publish' : 'save')
    const { data, error } = await supabase.rpc('answer_question', { p_id: q.id, p_public: pub, p_answer: answer, p_topic: topic, p_publish: publish, p_video: video || null })
    setBusy('')
    if (error) { toast(error.message, true); return null }
    const row = Array.isArray(data) ? data[0] : data
    toast(publish ? 'Published on the Questions page' : 'Answer saved')
    if (publish && row?.slug && q.status !== 'published') notifySearch(row.slug)
    onChange()
    return row
  }
  const unpublish = async () => {
    setBusy('unpublish')
    const { error } = await supabase.rpc('answer_question', { p_id: q.id, p_public: pub, p_answer: answer, p_topic: topic, p_publish: false, p_video: video || null })
    setBusy('')
    if (error) return toast(error.message, true)
    toast('Taken off the Questions page'); onChange()
  }
  const hide = async (h) => {
    const { error } = await supabase.rpc('hide_question', { p_id: q.id, p_hide: h })
    if (error) return toast(error.message, true)
    toast(h ? 'Hidden. You can bring it back from Hidden.' : 'Brought back'); onChange()
  }
  const current = { ...q, answer, video_url: video, public_question: pub }
  const sendWhatsApp = async () => {
    if (!answer.trim()) return toast('Write the answer first', true)
    if (answer !== (q.answer || '') || video !== (q.video_url || '')) await save(q.status === 'published')
    window.open(waLink(q.phone, answerMessage(current)), '_blank', 'noopener')
    await supabase.rpc('mark_question_sent', { p_id: q.id, p_via: 'whatsapp' })
    onChange()
  }
  const sendText = async () => {
    if (!answer.trim()) return toast('Write the answer first', true)
    if (answer !== (q.answer || '') || video !== (q.video_url || '')) await save(q.status === 'published')
    const msg = answerMessage(current, { channel: 'sms' })
    try { await navigator.clipboard.writeText(msg) } catch { /* not allowed */ }
    window.location.href = smsLink(q.phone, msg)
    toast(`Answer copied. Text it to ${q.phone} from the business phone.`)
    await supabase.rpc('mark_question_sent', { p_id: q.id, p_via: 'sms' })
    onChange()
  }
  const sendEmail = async () => {
    if (!answer.trim()) return toast('Write the answer first', true)
    if (answer !== (q.answer || '') || video !== (q.video_url || '')) { const ok = await save(q.status === 'published'); if (!ok) return }
    setBusy('email')
    try {
      const token = (await supabase.auth.getSession()).data?.session?.access_token
      const res = await fetch('/.netlify/functions/question-reply', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ id: q.id }) })
      const out = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(out.message || 'Could not send')
      toast(`Emailed to ${q.email}`); onChange()
    } catch (e) { toast(e.message, true) } finally { setBusy('') }
  }

  return (
    <article className="card qx-card">
      <div className="qx-top">
        <span className="qx-ref">{q.ref}</span>
        <span className="muted small">{when(q.created_at)} · {topicName(q.topic)}{q.product?.name ? ` · ${q.product.name}` : ''}{q.page ? ` · asked on ${q.page}` : ''}</span>
      </div>
      <p className="qx-asked">“{q.asked}”</p>
      <p className="small muted">
        {q.reply_by === 'whatsapp' ? <>Wants the answer on WhatsApp: <b>{q.name ? `${q.name}, ` : ''}{q.phone}</b></>
          : q.reply_by === 'sms' ? <>Wants the answer by text message: <b>{q.name ? `${q.name}, ` : ''}{q.phone}</b></>
          : q.reply_by === 'email' ? <>Wants the answer by email: <b>{q.name ? `${q.name}, ` : ''}{q.email}</b></>
          : 'Anonymous: answer it on the Questions page if it helps others.'}
        {q.reply_by !== 'none' && <> · {q.show_name ? 'OK to show their first name when published' : 'Stays anonymous when published'}</>}
        {q.sent_at && <> · <span className="ok">sent by {q.sent_via} {when(q.sent_at)}</span></>}
      </p>

      <div className="qx-grid">
        <label className="qx-field">
          <span>Question as it appears in public</span>
          <input value={pub} onChange={(e) => setPub(e.target.value)} placeholder="Rewrite it clearly, without names or numbers" />
        </label>
        <label className="qx-field qx-topic">
          <span>Topic</span>
          <select value={topic} onChange={(e) => setTopic(e.target.value)}>{TOPICS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        </label>
        <label className="qx-field qx-wide">
          <span>Your answer</span>
          <textarea rows={4} value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Answer as you would in person. Short and clear." />
        </label>
        <label className="qx-field qx-wide">
          <span>Video answer link <i>(optional: TikTok, Instagram, YouTube or Facebook)</i></span>
          <input value={video} onChange={(e) => setVideo(e.target.value)} placeholder="https://…" />
        </label>
      </div>

      <div className="qx-actions">
        <button type="button" className="btn" disabled={!!busy} onClick={() => save(q.status === 'published')}>{busy === 'save' ? 'Saving…' : 'Save answer'}</button>
        {q.status !== 'published'
          ? <button type="button" className="btn primary" disabled={!!busy || !answer.trim()} onClick={() => save(true)}>{busy === 'publish' ? 'Publishing…' : 'Publish on the site'}</button>
          : <>
              <a className="btn" href={questionUrl(q.slug)} target="_blank" rel="noreferrer">View page</a>
              <button type="button" className="btn ghost" disabled={!!busy} onClick={unpublish}>Unpublish</button>
            </>}
        {q.reply_by === 'whatsapp' && q.phone && <button type="button" className="btn good" disabled={!!busy || !answer.trim()} onClick={sendWhatsApp}>{q.sent_via === 'whatsapp' ? 'Send on WhatsApp again' : 'Send on WhatsApp'}</button>}
        {q.reply_by === 'sms' && q.phone && <button type="button" className="btn good" disabled={!!busy || !answer.trim()} onClick={sendText}>{q.sent_via === 'sms' ? 'Text again' : 'Send as text'}</button>}
        {q.reply_by === 'email' && q.email && <button type="button" className="btn good" disabled={!!busy || !answer.trim()} onClick={sendEmail}>{busy === 'email' ? 'Sending…' : q.sent_via === 'email' ? 'Email again' : 'Send by email'}</button>}
        {q.status !== 'hidden'
          ? <button type="button" className="btn ghost qx-hide" disabled={!!busy} onClick={() => hide(true)}>Hide</button>
          : <button type="button" className="btn ghost" onClick={() => hide(false)}>Bring back</button>}
      </div>
    </article>
  )
}

export default function Questions() {
  const [view, setView] = useState('new')
  const { data, loading, error, reload } = useData(async () => {
    const { data: rows, error: e } = await supabase.from('questions').select('*,product:products(name,slug)').order('created_at', { ascending: false }).limit(400)
    if (e) throw e
    return rows || []
  }, [])
  const rows = (data || []).filter((q) => q.status === view)
  const count = (k) => (data || []).filter((q) => q.status === k).length

  return (
    <div className="stack">
      <p className="muted small">
        People ask from the "Ask a question" button on every page, from product pages and from the cart. Answer the ones you choose:
        send the answer to the person (WhatsApp opens with the message ready, including their reference), and publish the useful ones so Google can find them.
        Names, numbers and emails are never shown on the site. Questions are never deleted; Hide keeps them out of the way.
      </p>
      <div className="segmented">
        {VIEWS.map(([k, l]) => <button key={k} type="button" className={view === k ? 'on' : ''} onClick={() => setView(k)}>{l}{count(k) ? ` (${count(k)})` : ''}</button>)}
      </div>
      {loading ? <Loading /> : error ? <Empty title="Questions could not load">{/relation .*questions/.test(error) ? 'Run SQL 73 in Supabase first.' : error}</Empty>
        : rows.length === 0 ? <Empty title={view === 'new' ? 'No new questions' : `Nothing in ${VIEWS.find(([k]) => k === view)[1]}`}>{view === 'new' ? 'New questions from the site appear here.' : null}</Empty>
        : rows.map((q) => <Question key={`${q.id}-${q.updated_at}`} q={q} onChange={reload} />)}
    </div>
  )
}
