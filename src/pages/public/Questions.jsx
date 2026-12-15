// Public questions and answers: what people asked, answered by the team.
// Never shows who asked. Each answer has its own page so Google can find it.
import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { TOPICS, topicName, openAsk } from '../../lib/questions'
import { Loading } from '../../components/ui'
import Icon from '../../lib/icons'

const day = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const COLS = 'slug,question,answer,topic,video_url,published_at,asked_at,product_slug,product_name,asked_by'

function useTitle(t) { useEffect(() => { if (t) document.title = t }, [t]) }

export function QuestionsIndex() {
  const [rows, setRows] = useState(null)
  const [topic, setTopic] = useState('')
  const [q, setQ] = useState('')
  useTitle('Questions and answers | ZaMarket')
  useEffect(() => {
    supabase.from('public_questions').select(COLS).order('published_at', { ascending: false }).limit(500)
      .then(({ data }) => setRows(data || []), () => setRows([]))
  }, [])
  const used = useMemo(() => TOPICS.filter(([k]) => (rows || []).some((r) => r.topic === k)), [rows])
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const list = (rows || []).filter((r) => (!topic || r.topic === topic)
    && words.every((w) => `${r.question} ${r.answer} ${r.product_name || ''}`.toLowerCase().includes(w)))

  return (
    <div className="qa">
      <header className="qa-head">
        <h1>Questions and answers</h1>
        <p>Real questions from people shopping on ZaMarket, answered by our team in Lusaka. Can't find yours? Ask, and you can stay anonymous.</p>
        <div className="qa-tools">
          <label className="qa-search"><Icon.search /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search questions" aria-label="Search questions" /></label>
          <button type="button" className="btn primary" onClick={() => openAsk()}><Icon.message /> Ask a question</button>
        </div>
        {used.length > 1 && (
          <div className="qa-topics" role="tablist" aria-label="Topics">
            <button type="button" className={!topic ? 'on' : ''} onClick={() => setTopic('')}>All</button>
            {used.map(([k, l]) => <button type="button" key={k} className={topic === k ? 'on' : ''} onClick={() => setTopic(k)}>{l}</button>)}
          </div>
        )}
      </header>

      {rows === null ? <Loading /> : list.length === 0 ? (
        <div className="qa-empty">
          <p>{rows.length ? 'No questions match that yet.' : 'The first answers will appear here soon.'}</p>
          <button type="button" className="btn primary" onClick={() => openAsk()}>Ask the first question</button>
        </div>
      ) : (
        <ul className="qa-list">
          {list.map((r) => (
            <li key={r.slug}>
              <Link to={`/questions/${r.slug}`} className="qa-item">
                <span className="qa-meta">{topicName(r.topic)}{r.product_name ? ` · ${r.product_name}` : ''}{r.asked_by ? ` · Asked by ${r.asked_by}` : ''}{r.video_url ? ' · Video answer' : ''}</span>
                <strong>{r.question}</strong>
                <p>{r.answer.length > 180 ? `${r.answer.slice(0, 180).trim()}…` : r.answer}</p>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function QuestionPage() {
  const { slug } = useParams()
  const [r, setR] = useState(null)
  const [more, setMore] = useState([])
  useTitle(r ? `${r.question} | ZaMarket` : null)
  useEffect(() => {
    setR(null)
    supabase.from('public_questions').select(COLS).eq('slug', slug).maybeSingle().then(({ data }) => {
      setR(data || false)
      if (data) supabase.from('public_questions').select('slug,question').eq('topic', data.topic).neq('slug', slug).order('published_at', { ascending: false }).limit(5).then(({ data: m }) => setMore(m || []))
    }, () => setR(false))
  }, [slug])

  if (r === null) return <Loading />
  if (!r) return <div className="qa"><div className="qa-empty"><p>This question is not available.</p><Link className="btn" to="/questions">All questions</Link></div></div>
  return (
    <article className="qa qa-one">
      <Link to="/questions" className="qa-back">← All questions</Link>
      <span className="qa-meta">{topicName(r.topic)}{r.asked_by ? ` · Asked by ${r.asked_by}` : ''} · Answered {day(r.published_at)}</span>
      <h1>{r.question}</h1>
      <div className="qa-answer">
        <span className="qa-by">Answer from ZaMarket</span>
        {r.answer.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}
        {r.video_url && <a className="btn qa-video" href={r.video_url} target="_blank" rel="noopener noreferrer"><Icon.camera /> Watch the video answer</a>}
      </div>
      {r.product_slug && <Link className="qa-product" to={`/p/${r.product_slug}`}>See {r.product_name} <Icon.arrow /></Link>}
      <div className="qa-ask-more">
        <p>Have a different question?</p>
        <button type="button" className="btn primary" onClick={() => openAsk()}>Ask us</button>
      </div>
      {more.length > 0 && (
        <section className="qa-more">
          <h2>More about {topicName(r.topic).toLowerCase()}</h2>
          <ul>{more.map((m) => <li key={m.slug}><Link to={`/questions/${m.slug}`}>{m.question}</Link></li>)}</ul>
        </section>
      )}
    </article>
  )
}

// On a product page: the answered questions about this product, and a button
// to ask one. Shows nothing but the button when there are none yet.
export function ProductQuestions({ product }) {
  const [rows, setRows] = useState([])
  useEffect(() => {
    if (!product?.slug) return
    supabase.from('public_questions').select('slug,question,answer').eq('product_slug', product.slug).order('published_at', { ascending: false }).limit(6)
      .then(({ data }) => setRows(data || []), () => setRows([]))
  }, [product?.slug])
  return (
    <section className="pdp-section wide qa-pdp" id="questions">
      <div className="qa-pdp-head">
        <h2>Questions about this</h2>
        <button type="button" className="btn" onClick={() => openAsk({ product: { id: product.id, name: product.name, car: product.offering_type === 'vehicle' } })}><Icon.message /> Ask a question</button>
      </div>
      {rows.length === 0
        ? <p className="muted">No questions yet. Ask anything about it: a real person answers, and you can stay anonymous.</p>
        : rows.map((r) => <div key={r.slug} className="faq"><strong>{r.question}</strong><p>{r.answer}</p></div>)}
    </section>
  )
}
