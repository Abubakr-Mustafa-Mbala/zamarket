// Item requests: who asked for things that are not in stock yet. Nothing was
// paid and nothing was sold. Buy it with your own money when enough people
// ask, put it in stock, then tell them one by one on WhatsApp.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { Loading, Empty, useToast } from '../../components/ui'
import { money } from '../../lib/format'
import { waLink } from '../../lib/questions'

const when = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })

export default function ItemRequests({ vendor = false }) {
  const toast = useToast()
  const [view, setView] = useState('waiting')
  const { data, loading, error, reload } = useData(async () => {
    const { data: rows, error: e } = await supabase.from('product_requests')
      .select('*,product:products(id,name,slug,price,fulfilment,status)').order('created_at', { ascending: false }).limit(1000)
    if (e) throw e
    return rows || []
  }, [])
  const rows = (data || []).filter((r) => (view === 'waiting' ? r.status === 'waiting' : r.status !== 'waiting'))
  const groups = Object.values(rows.reduce((g, r) => {
    const k = r.product?.id || r.product_id
    g[k] = g[k] || { product: r.product, people: [] }
    g[k].people.push(r)
    return g
  }, {})).sort((a, b) => b.people.length - a.people.length)

  const mark = async (ids, status) => {
    const { error: e } = await supabase.rpc('mark_requests', { p_ids: ids, p_status: status })
    if (e) return toast(e.message, true)
    reload()
  }
  const message = (r) => {
    const first = String(r.name || '').trim().split(/\s+/)[0]
    const link = r.product?.slug ? `https://zamarket.shop/p/${r.product.slug}` : 'https://zamarket.shop'
    return `Hi${first ? ` ${first}` : ''}, this is ZaMarket. You asked us to tell you when ${r.product?.name || 'your item'} is in stock. It's in now${r.product?.price ? ` at ${money(r.product.price)}` : ''}. If you still want it, order here: ${link}\n\nIf you no longer need it, no problem.`
  }
  const productsLink = vendor ? '/vendor/products' : '/admin/products'

  return (
    <div className="stack">
      <p className="muted small">
        People who tapped "Request this item". Nothing has been paid and nothing is sold yet. When enough people ask, buy it with your own money,
        switch it to "Ready in stock" in <Link to={productsLink}>products</Link>, then tell each person below. They decide then whether to buy.
      </p>
      <div className="segmented">
        <button type="button" className={view === 'waiting' ? 'on' : ''} onClick={() => setView('waiting')}>Waiting</button>
        <button type="button" className={view === 'done' ? 'on' : ''} onClick={() => setView('done')}>Told or closed</button>
      </div>
      {loading ? <Loading /> : error ? <Empty title="Requests could not load">{/product_requests/.test(error) ? 'Run SQL 74 in Supabase first.' : error}</Empty>
        : groups.length === 0 ? <Empty title={view === 'waiting' ? 'No one is waiting' : 'Nothing here yet'}>{view === 'waiting' ? 'Requests appear here when buyers ask for an item that is not in stock.' : null}</Empty>
        : groups.map((g) => {
          const inStock = g.product && g.product.fulfilment !== 'request' && g.product.status === 'published'
          const qty = g.people.reduce((n, r) => n + (r.quantity || 1), 0)
          return (
            <article key={g.product?.id} className="card stack-sm">
              <div className="between wrap">
                <div>
                  <h3 style={{ margin: 0 }}>{g.product?.name || 'Removed product'}</h3>
                  <p className="small muted" style={{ margin: '2px 0 0' }}>{g.people.length} {g.people.length === 1 ? 'person' : 'people'} · {qty} wanted{inStock ? ' · in stock now' : ' · not in stock yet'}</p>
                </div>
                {view === 'waiting' && !inStock && <span className="small muted">Put it in stock first, then tell them.</span>}
              </div>
              {g.people.map((r) => (
                <div key={r.id} className="between small wrap" style={{ gap: 8, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                  <span><b>{r.name || 'No name'}</b> · {r.phone} · {r.quantity || 1} wanted · asked {when(r.created_at)}{r.told_at ? ` · told ${when(r.told_at)}` : ''}</span>
                  <span className="btn-row">
                    {view === 'waiting' ? <>
                      <a className={`btn sm ${inStock ? 'good' : ''}`} href={waLink(r.phone, message(r))} target="_blank" rel="noreferrer"
                        onClick={() => { if (inStock) mark([r.id], 'told') }}
                        aria-disabled={!inStock} style={inStock ? undefined : { opacity: .5, pointerEvents: 'none' }}>Tell on WhatsApp</a>
                      <button type="button" className="btn sm ghost" onClick={() => mark([r.id], 'closed')}>Close</button>
                    </> : <button type="button" className="btn sm ghost" onClick={() => mark([r.id], 'waiting')}>Back to waiting</button>}
                  </span>
                </div>
              ))}
            </article>
          )
        })}
    </div>
  )
}
