// Settings → Speed: make the small copies of every photo the site shows that
// does not have them yet (photos uploaded before small copies existed).
// Runs in this browser, a few photos at a time, and can be stopped and
// started again: photos already done are skipped.
import { useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { SIZES, makeVariants, sized } from '../lib/img'

const TABLES = [
  ['products', 'images'],
  ['vendors', 'logo_url,cover_url'],
  ['meal_deals', 'cover_url,review_images,proof_images'],
  ['posts', '*'],
  ['reviews', 'photo_url'],
  ['featured_slots', 'image_url'],
]
const FIND = /https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\/(?:product-images|blog-media)\/[^"'?\s)\\]+?\.(?:jpe?g|png|webp)/gi

// Every photo address the site shows, once each.
export async function shownPhotos() {
  const found = new Set()
  for (const [table, cols] of TABLES) {
    const { data, error } = await supabase.from(table).select(cols).limit(5000)
    if (error) continue
    for (const m of JSON.stringify(data || []).matchAll(FIND)) if (!m[0].includes('/v/')) found.add(m[0])
  }
  return [...found]
}

const has = (url) => fetch(url, { method: 'HEAD', cache: 'no-store' }).then((r) => r.ok, () => false)

export default function SmallPhotos() {
  const [state, setState] = useState({ phase: 'idle' })
  const stop = useRef(false)

  const run = async () => {
    stop.current = false
    setState({ phase: 'finding' })
    let list
    try { list = await shownPhotos() } catch (e) { setState({ phase: 'error', msg: e.message }); return }
    const tally = { total: list.length, done: 0, made: 0, skipped: 0, failed: 0, savedKB: 0 }
    setState({ phase: 'running', ...tally })
    const next = () => list.shift()
    const worker = async () => {
      for (let url = next(); url && !stop.current; url = next()) {
        try {
          if (await has(sized(url, SIZES.big)) && await has(sized(url, SIZES.card))) { tally.skipped += 1 }
          else {
            const m = /\/object\/public\/([^/]+)\/(.+)$/.exec(url)
            const blob = await fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject(new Error(`${r.status}`))))
            await makeVariants(supabase, m[1], decodeURIComponent(m[2]), blob)
            tally.made += 1
            tally.savedKB += Math.round(blob.size / 1024)
          }
        } catch { tally.failed += 1 }
        tally.done += 1
        setState({ phase: 'running', ...tally })
      }
    }
    await Promise.all([worker(), worker(), worker()])
    setState({ phase: stop.current ? 'stopped' : 'finished', ...tally })
  }

  const s = state
  const pct = s.total ? Math.round((s.done / s.total) * 100) : 0
  return (
    <section className="card stack-sm">
      <h3>Speed: small photos</h3>
      <p className="small muted">
        Phones now download each photo at the size it is shown, not the full original, so pages load much faster on mobile data.
        New photos get their small copies when they are uploaded. Press the button once to make them for photos added before this.
        Originals are kept unchanged. Safe to run again: photos already done are skipped.
      </p>
      {s.phase === 'idle' && <div><button type="button" className="btn primary" onClick={run}>Make small copies of older photos</button></div>}
      {s.phase === 'finding' && <p className="small">Finding the photos the site shows…</p>}
      {['running', 'stopped', 'finished'].includes(s.phase) && (
        <div className="stack-sm">
          <div style={{ height: 8, borderRadius: 99, background: 'var(--line, #2c2c2e)', overflow: 'hidden' }}><div style={{ width: `${pct}%`, height: '100%', background: 'var(--accent, #7c3aed)', transition: 'width .2s' }} /></div>
          <p className="small">{s.done} of {s.total} photos · {s.made} made · {s.skipped} already done{s.failed ? ` · ${s.failed} could not be read` : ''}</p>
          {s.phase === 'running' && <div><button type="button" className="btn sm" onClick={() => { stop.current = true }}>Stop</button> <span className="tiny muted">Keep this page open until it finishes.</span></div>}
          {s.phase === 'stopped' && <div><button type="button" className="btn sm primary" onClick={run}>Carry on</button></div>}
          {s.phase === 'finished' && <p className="small ok strong">Done. Every photo the site shows now has its small copies.</p>}
        </div>
      )}
      {s.phase === 'error' && <p className="small bad">{s.msg}</p>}
    </section>
  )
}
