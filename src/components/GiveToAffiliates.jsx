import { useEffect, useRef, useState } from 'react'
import { cardStart, givenVideos, giveVideo, knowsCard, openCaption, showVideo } from '../lib/shareKit'

// One finished video → the academy, for affiliates to download with their
// own link. Nothing is sent to anyone: it only appears in the academy.
export function GiveForm({ v, toast, onDone }) {
  const [title, setTitle] = useState(String(v.title || '').replace(/ · (with nasheed|no background sound)$/, ''))
  const [caption, setCaption] = useState(openCaption(v.caption))
  const [cta, setCta] = useState(String(v.kit?.end?.cta || v.spec?.script?.end?.cta || 'Order it on ZaMarket').slice(0, 60))
  const [endAt, setEndAt] = useState(() => cardStart(v))
  const [stage, setStage] = useState('')
  const film = useRef(null)
  useEffect(() => { if (film.current) film.current.currentTime = endAt }, [endAt])
  const send = async () => {
    if (title.trim().length < 2) return toast('Give it a name first', true)
    setStage('Starting…')
    try { await giveVideo(v, { title, caption, cta, endAt }, setStage); toast('It is in the academy now'); onDone() } catch (e) { toast(e.message || 'It could not be sent. Try again.', true) }
    setStage('')
  }
  return (
    <div className="vx-addnasheed">
      <label className="vx-give"><b>Name in the academy</b><input value={title} maxLength={140} onChange={(e) => setTitle(e.target.value)} disabled={!!stage} /></label>
      <label className="vx-give"><b>Call to action on the closing card</b><input value={cta} maxLength={60} onChange={(e) => setCta(e.target.value)} disabled={!!stage} /></label>
      <label className="vx-give"><b>Caption</b><textarea rows={5} value={caption} maxLength={2800} onChange={(e) => setCaption(e.target.value)} disabled={!!stage} /><small className="vx-muted">{'{link}'} becomes each affiliate’s own link.</small></label>
      {!knowsCard(v) && (
        <label className="vx-give"><b>Where does the closing card start? {endAt.toFixed(1)}s</b>
          <video ref={film} src={v.url} muted playsInline preload="auto" />
          <input type="range" min="0.5" max={Math.max(1, (v.seconds || 6) - 0.5)} step="0.1" value={endAt} onChange={(e) => setEndAt(Number(e.target.value))} disabled={!!stage} />
          <small className="vx-muted">This video was made before we kept that. Slide until you see the first moment of the card with the link. From there, each affiliate’s own card is shown.</small>
        </label>
      )}
      <button type="button" className="vx-btn primary big" disabled={!!stage} onClick={send}>{stage || 'Put it in the academy'}</button>
      <small className="vx-muted">Affiliates choose the sound: as you made it{v.plain && v.plain !== 'silent' ? ', the voice only' : ''}, their own voice, or none. They cannot add music here.</small>
    </div>
  )
}

export function GivenList({ toast, tick, kind = 'video' }) {
  const [list, setList] = useState(null)
  useEffect(() => { givenVideos(kind).then(setList, () => setList([])) }, [tick, kind])
  if (!list?.length) return null
  const flip = async (x) => {
    try { await showVideo(x.id, !x.active); setList((l) => l.map((y) => (y.id === x.id ? { ...y, active: !x.active } : y))); toast(x.active ? 'Hidden from the academy. You can show it again.' : 'Back in the academy') } catch (e) { toast(e.message, true) }
  }
  return (
    <details className="vx-given">
      <summary><b>In the academy</b> <em>{list.filter((x) => x.active).length}</em></summary>
      <ul>{list.map((x) => (
        <li key={x.id} className={x.active ? '' : 'is-off'}>
          {x.pic ? <img src={x.pic} alt="" loading="lazy" /> : <span />}
          <span><b>{x.title}</b><small className="vx-muted">{x.active ? 'Affiliates can download it' : 'Hidden'}</small></span>
          <button type="button" className="vx-btn outline" onClick={() => flip(x)}>{x.active ? 'Hide' : 'Show again'}</button>
        </li>
      ))}</ul>
    </details>
  )
}
