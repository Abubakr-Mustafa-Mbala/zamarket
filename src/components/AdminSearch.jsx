import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { waNumber } from '../lib/phone'
import { ALL_TOOLS } from '../lib/marketingTools'
import { searchPages, RECORD_KINDS } from '../lib/adminSearch'

// One box at the top of the workspace that finds everything: pages and tools
// by name or what they are for, and records (products, cars, orders,
// customers, affiliates, sellers, leads, businesses, buyer requests) by name,
// code, order number or phone number. People come with Call and WhatsApp.
// "/" or Ctrl+K jumps here; Enter opens the first result.
export default function AdminSearch({ nav = [] }) {
  const go = useNavigate()
  const [q, setQ] = useState('')
  const [open, setOpen] = useState(false)
  const [at, setAt] = useState(0)
  const [recs, setRecs] = useState({ q: '', rows: [], busy: false })
  const box = useRef(null)
  const pages = useMemo(() => searchPages(q, nav, ALL_TOOLS), [q, nav])

  useEffect(() => {
    const t = q.trim()
    if (t.length < 2) return undefined
    let live = true
    const timer = setTimeout(async () => {
      setRecs((r) => ({ ...r, busy: true }))
      const { data } = await supabase.rpc('admin_search', { p_q: t })
      if (live) setRecs({ q: t, rows: Array.isArray(data) ? data : [], busy: false })
    }, 220)
    return () => { live = false; clearTimeout(timer) }
  }, [q])

  const rows = recs.q === q.trim() ? recs.rows : []
  const groups = useMemo(() => {
    const out = []
    const named = pages.filter((p) => p.score < 2)
    const related = pages.filter((p) => p.score >= 2)
    if (named.length) out.push({ label: 'Pages and tools', items: named })
    for (const k of Object.keys(RECORD_KINDS)) {
      const items = rows.filter((r) => r.kind === k || (k === 'car' && r.kind === 'product' && r.link?.startsWith('/admin/vehicles/')))
        .filter((r) => k !== 'product' || !r.link?.startsWith('/admin/vehicles/'))
      if (items.length) out.push({ label: RECORD_KINDS[k], items: items.map((r) => ({ ...r, to: r.link, label: r.title, where: r.sub })) })
    }
    if (related.length) out.push({ label: named.length ? 'More tools' : 'Tools', items: related })
    return out
  }, [pages, rows])
  const flat = groups.flatMap((g) => g.items)

  useEffect(() => {
    const key = (e) => {
      const typing = /input|textarea|select/i.test(e.target?.tagName || '') || e.target?.isContentEditable
      if ((e.key === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !typing)) { e.preventDefault(); box.current?.focus(); setOpen(true) }
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [])
  const pick = (x) => { if (!x) return; go(x.to); setQ(''); setOpen(false); box.current?.blur() }
  const waiting = q.trim().length >= 2 && (recs.busy || recs.q !== q.trim())

  let i = -1
  return (
    <div className="admin-search" role="search">
      <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" strokeWidth="2" /><path d="m20 20-3.5-3.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" /></svg>
      <input ref={box} value={q} placeholder="Search everything: a product, order, name, phone, tool…" aria-label="Search everything"
        onChange={(e) => { setQ(e.target.value); setAt(0); setOpen(true) }} onFocus={() => setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setAt((n) => Math.min(n + 1, flat.length - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((n) => Math.max(n - 1, 0)) }
          else if (e.key === 'Enter') { e.preventDefault(); pick(flat[at]) }
          else if (e.key === 'Escape') { setQ(''); setOpen(false); e.currentTarget.blur() }
        }} />
      {open && q.trim() && (
        <div className="admin-search-list" role="listbox" aria-label="Search results">
          {groups.map((g) => (
            <div key={g.label} className="as-group">
              <p className="as-h">{g.label}</p>
              {g.items.map((x) => {
                i += 1
                const n = i
                return (
                  <div key={(x.id || x.to) + x.label} role="option" aria-selected={n === at} className={`as-row${n === at ? ' on' : ''}`}>
                    <button type="button" className="as-main" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(x)}>
                      <strong>{x.label}</strong>{x.where && <span>{x.where}</span>}
                    </button>
                    {x.phone && waNumber(x.phone) && (
                      <span className="as-acts">
                        <a href={`tel:${String(x.phone).replace(/[^\d+]/g, '')}`} onMouseDown={(e) => e.preventDefault()} aria-label={`Call ${x.label}`}>Call</a>
                        <a href={`https://wa.me/${waNumber(x.phone)}`} target="_blank" rel="noreferrer" onMouseDown={(e) => e.preventDefault()} aria-label={`WhatsApp ${x.label}`}>WhatsApp</a>
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          {!flat.length && <p className="none">{waiting ? 'Searching…' : 'Nothing found. Try a name, a phone number or an order number.'}</p>}
          {flat.length > 0 && waiting && <p className="as-more">Looking for more…</p>}
        </div>
      )}
    </div>
  )
}
