import BonusList from '../../components/BonusList'
import { PRODUCT_WORD } from '../../lib/statuses'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import Statements from '../../components/Statements'
import { useState, useEffect, useMemo } from 'react'
import { supabase, q } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { useActingVendor, useActingSaved } from '../../lib/actingVendor'
import { money, date, n, title } from '../../lib/format'
import { Badge, Table, Loading, Modal, Stat, Empty, useToast, Stars, Tabs, CopyLine, Field, Input, Select, Textarea, Segmented } from '../../components/ui'
import { niceDate } from '../../lib/madeToOrder'
import { ProductEditor } from '../admin/Products'
import AddProduct, { Count } from './AddProduct'
import { fromProduct, isEasy } from '../../lib/sellerListing'
import { PHOTO_TIPS } from '../../lib/photos'
import PhotoUpload from '../../components/PhotoUpload'
import BigActions from '../../components/BigActions'
import DashboardTrend from '../../components/DashboardTrend'
import Icon from '../../lib/icons'
import { THEMES, STYLES, themeVars, readableOn } from '../../lib/storeTheme'
import PayoutRequest from '../../components/PayoutRequest'
import ShareStore from '../../components/ShareStore'
import QrCode from '../../components/QrCode'
import Statement from '../../components/Statement'
import CreativeStudio from '../shared/CreativeStudio'
import { AD_REQUESTS_ON } from '../../lib/marketingTools'

// Normally the shop belongs to whoever is signed in. When a staff member is
// setting a shop up on a seller's behalf, the acting context names that shop
// instead and these same screens point at it. Both hooks run every render —
// short-circuiting with || would skip one, and React counts hooks.
const useVendor = () => {
  const acting = useActingVendor()
  const { profile } = useAuth()
  return acting || profile?.partner || null
}

export function VendorHome() {
  const v = useVendor()
  const { settings } = useAuth()
  const { data, loading } = useData(async () => v ? {
    sum: await q(supabase.rpc('vendor_summary')),
    setts: await q(supabase.from('settlements').select('marketplace_fee,net_payable,status').eq('vendor_id', v.id)),
    products: await q(supabase.from('products').select('id,name,status,images,category,fulfilment').eq('vendor_id', v.id)),
    sections: await q(supabase.from('store_sections').select('id,name,sort').eq('vendor_id', v.id).order('sort')),
    store: await q(supabase.rpc('vendor_store_stats')),
    // Discounts ZaMarket has suggested against this seller's money. They do
    // nothing until the seller accepts, so the seller has to be told.
    coupons: await q(supabase.rpc('my_coupons')),
  } : null, [v?.id])
  if (!v) return <Empty title="No vendor profile">Your account isn't linked to an approved vendor application.</Empty>
  if (loading || !data) return <Loading />
  // vendor_summary answers null when it cannot match the caller to a seller
  // record -- a seller who has only just been approved, say. Reading a field
  // off that null used to take the whole home screen down, so a brand-new
  // seller's first sight of their dashboard was an error page. An empty
  // summary draws zeros instead.
  const sum = { sales: 0, units: 0, returns: 0, to_make: 0, new: 0, completed: 0,
    rating: null, referral_earned: 0, eligible: 0, ...(data.sum || {}) }
  if (!Array.isArray(sum.reviews)) sum.reviews = []
  data.setts = Array.isArray(data.setts) ? data.setts : []
  const open = data.setts.filter((s) => ['pending', 'eligible', 'approved'].includes(s.status)).reduce((t, s) => t + n(s.net_payable), 0)
  const paid = data.setts.filter((s) => s.status === 'paid').reduce((t, s) => t + n(s.net_payable), 0)
  const fees = data.setts.filter((s) => s.status !== 'cancelled').reduce((t, s) => t + n(s.marketplace_fee), 0)
  const couponsWaiting = (data.coupons || []).filter((c) => c.needs_my_answer).length
  return (
    <div className="stack">
      <div className="page-head workspace-page-head vendor-home-head"><div><span className="eyebrow"><span className="status-dot" /> YOUR BUSINESS, AT A GLANCE</span><h1>Welcome back, {v.business_name}.</h1><p>Stay on top of orders, keep your catalogue fresh and grow your storefront.</p></div><div className="btn-row"><Link className="btn" to="/vendor/shopfront">Edit shopfront</Link><Link className="btn primary" to="/vendor/products?add=new">Add a product</Link></div></div>

      <BigActions items={[
        {
          to: '/vendor/orders', icon: <Icon.box />, urgent: sum.to_make > 0,
          label: sum.to_make > 0 ? 'Orders to prepare' : 'Orders',
          note: sum.to_make > 0 ? 'Someone is waiting for these' : 'Nothing waiting right now',
          value: sum.to_make > 0 ? sum.to_make : null,
        },
        {
          to: '/vendor/payouts', icon: <Icon.tag />, tone: open > 0 ? 'money' : '',
          label: 'Money coming to you', note: open > 0 ? 'Waiting to be paid out' : 'Nothing owed at the moment',
          value: open > 0 ? money(open) : null,
        },
        {
          to: '/vendor/products?add=new', icon: <Icon.box />,
          label: 'Add a product', note: 'Photo, name, price. We do the rest.',
        },
        {
          to: '/vendor/marketing', icon: <Icon.message />,
          label: 'Share your shop', note: 'Make a picture or a price list for WhatsApp',
        },
        ...(couponsWaiting > 0 ? [{
          to: '/vendor/coupons', icon: <Icon.tag />, urgent: true,
          label: couponsWaiting === 1 ? 'A discount needs your approval' : 'Discounts need your approval',
          note: 'ZaMarket suggested these. They only start once you accept.',
          value: couponsWaiting,
        }] : []),
      ]} />

      <div className="grid-4">
        <Stat hero label="Sales" value={money(sum.sales)} sub={`${sum.units} units`} />
        <Stat label="Payouts coming" value={money(open)} tone="copper" />
        <Stat label="Paid to you" value={money(paid)} />
        <Stat label="Marketplace fees" value={money(fees)} sub={`${sum.returns} returns / refunds`} />
      </div>
      {data.store?.slug && (
        <div className="card stack-sm">
          <div className="between"><h3>Your store link</h3><Link to="/vendor/marketing" className="small">Share and advertise</Link></div>
          <CopyLine text={`${window.location.origin}/${data.store.slug}`} />
          <p className="small muted">Share it on Instagram, WhatsApp or Facebook. It takes people straight into your shop instead of the marketplace. So far: {data.store.own_orders} order{data.store.own_orders === 1 ? '' : 's'}, {money(data.store.own_sales)}.</p>
        </div>
      )}
      <DashboardTrend scope="vendor" id={v.id} href="/vendor/earnings" />
      <VendorTraffic />
      <section className="card stack-sm">
        <h3>Your link to ZaMarket</h3>
        <p className="small muted">Share this with anyone. If they buy from your store, you receive exactly what you asked for, as always. {Number(settings.vendor_referral_pct) > 0 ? ` If they buy from another seller here, you still earn ${Number(settings.vendor_referral_pct)}% of what they spend.` : ''}</p>
        <ShareStore store={v} products={(data.products || []).filter((x) => x.status === 'published')} sections={data.sections || []} settings={settings} link={`${window.location.origin}/${v.slug}`} className="btn buy" label="Make a picture of my shop" />
        <div className="store-qr">
          <QrCode value={`${window.location.origin}/${v.slug}`} size={132} />
          <div>
            <strong>Your store's QR code</strong>
            <p className="small muted">Print it on a card, a flyer or your shop window. Anyone who scans it lands on your store.</p>
            <p className="tiny muted">{window.location.host}/{v.slug}</p>
          </div>
        </div>
        {v.ref_code
          ? <CopyLine text={`${window.location.origin}/v/${v.ref_code}`} />
          : null}
        {Number(sum.referral_earned) > 0 && <p className="small">Earned from people you sent: <strong className="copper">{money(sum.referral_earned)}</strong></p>}
      </section>
      <Link to="/vendor/earnings" className="card between" style={{ color: 'inherit' }}><span><span className="strong">See your earnings chart</span><br /><span className="small muted">Day by day, pick any dates, all your records</span></span><span aria-hidden>›</span></Link>
      <div className="grid-2 tight">
        <div className="card"><h3 className="mb">Products</h3>{['published', 'submitted', 'draft', 'rejected'].map((st) => <div key={st} className="between small"><Badge status={st} /><span>{data.products.filter((p) => p.status === st).length}</span></div>)}</div>
        <div className="card stack-sm"><div className="between"><h3>Reviews</h3>{sum.rating && <Stars n={sum.rating} />}</div>{sum.reviews.length === 0 ? <p className="small muted">No reviews yet.</p> : sum.reviews.map((r, i) => <div key={i} className="small"><Stars n={r.rating} /> {r.comment || <span className="muted">No comment</span>}</div>)}</div>
      </div>
      <div className="card small muted">
        <p className="strong" style={{ color: 'var(--ink)' }}>How selling on ZaMarket works</p>
        <p className="mt">Customers order and pay through ZaMarket. We confirm every order, then you can see the customer's phone and address. When the order is complete, your share appears under Payouts and we pay you. Payments for ZaMarket orders always go through ZaMarket.</p>
      </div>
    </div>
  )
}

const wa = (text) => `https://wa.me/260961890260?text=${encodeURIComponent(text)}`
const PRODUCT_LINE = {
  draft: ['Not sent yet', 'wait'], submitted: ['ZaMarket is checking it', 'wait'], published: ['In the shop', 'ok'],
  out_of_stock: ['Sold out', 'off'], rejected: ['Needs a change', 'bad'], suspended: ['On hold', 'bad'],
}
export function VendorProducts() {
  const nav = useNavigate()
  const v = useVendor()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const add = params.get('add')
  // Opening a step page is a place of its own, so the phone's back button closes it.
  const open = (id) => { const p = new URLSearchParams(params); p.set('add', id); setParams(p) }
  const close = () => { const p = new URLSearchParams(params); p.delete('add'); setParams(p, { replace: true }) }
  const [edit, setEdit] = useState(null)
  const [counting, setCounting] = useState(null)
  const { data, loading, error, reload } = useData(() => v ? q(supabase.from('products').select('*').eq('vendor_id', v.id).order('created_at', { ascending: false })).then((rows) => (rows || []).filter((p) => !p.lunch_only)) : Promise.resolve([]), [v?.id])
  const setAvailability = async (p) => {
    const { error: e } = await supabase.rpc('vendor_set_availability', { p_product: p.id, p_available: p.status !== 'published' })
    if (e) return toast(e.message, true)
    toast(p.status === 'published' ? 'Marked sold out. Customers cannot order it.' : 'Back in the shop')
    reload()
  }
  const feature = async (p) => {
    const { error: e } = await supabase.rpc('vendor_set_featured', { p_product: p.id, p_on: !p.featured_in_store })
    if (e) return toast(e.message, true)
    toast(p.featured_in_store ? 'No longer first in your shop' : 'Shows first in your shop, and can appear on the ZaMarket front page')
    reload()
  }
  if (!v) return <Empty title="No vendor profile" />
  if (add && (add === 'new' || data)) {
    const like = add.startsWith('like-')
    const p = add === 'new' ? null : (data || []).find((x) => x.id === (like ? add.slice(5) : add))
    if (add === 'new' || p) {
      return <AddProduct key={add} vendorId={v.id} start={p ? fromProduct(p, { copy: like }) : null} sent={!like && p?.status === 'submitted'}
        reason={!like && ['rejected', 'suspended'].includes(p?.status) ? p.rejection_reason : null} onClose={close} onSaved={reload}
        onFullForm={(id) => { const full = (data || []).find((x) => x.id === id); close(); if (full) setEdit(full) }} />
    }
  }
  const openItem = (p) => (p.offering_type === 'vehicle' ? nav(`/vendor/vehicles/${p.id}`) : isEasy(p) ? open(p.id) : setEdit(p))
  const canEdit = (p) => ['draft', 'submitted', 'rejected', 'suspended'].includes(p.status)
  const rows = [...(data || [])].sort((x, y) => (y.status === 'rejected') - (x.status === 'rejected'))
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>My products</h1><p>{rows.length ? `${rows.length} product${rows.length === 1 ? '' : 's'}, ${rows.filter((p) => p.status === 'published').length} in the shop.` : 'Add your first one. It takes about two minutes.'}</p></div>
      </div>
      <button type="button" className="ap-new" onClick={() => open('new')}><span aria-hidden>+</span><div><b>Add a product</b><small>Photo, name, price. We do the rest.</small></div></button>
      {error && <div className="card" role="alert">Your products did not load. <button type="button" className="btn sm" onClick={reload}>Try again</button></div>}
      {loading && !data ? <Loading /> : (
        <div className="ap-list">
          {rows.map((p) => {
            const [word, tone] = PRODUCT_LINE[p.status] || [PRODUCT_WORD[p.status] || p.status, 'off']
            const live = ['published', 'out_of_stock'].includes(p.status)
            const car = p.offering_type === 'vehicle'
            return (
              <article key={p.id} className="ap-item">
                <button type="button" className="ap-item-top" onClick={() => (canEdit(p) || car ? openItem(p) : window.open(`/p/${p.slug}`, '_blank'))}>
                  {p.images?.[0] ? <img src={p.images[0]} alt="" loading="lazy" /> : <span className="ap-noimg">No photo</span>}
                  <span className="ap-item-text">
                    <b>{p.name}</b>
                    <span className={`ap-state ${tone}`}>{word}</span>
                    <small>{Number(p.vendor_price) > 0 ? `You receive ${money(p.vendor_price)}. ` : ''}{Number(p.price) > 0 ? `Customers pay ${money(p.price)}.` : ''}</small>
                    {live && !car && <small>{p.fulfilment !== 'in_stock' ? 'Made when ordered' : p.tracks_stock ? `${p.stock_available} left` : 'Not counted'}</small>}
                  </span>
                </button>
                {['rejected', 'suspended'].includes(p.status) && p.rejection_reason && <p className="ap-reason"><b>What to change:</b> {p.rejection_reason}</p>}
                <div className="ap-item-do">
                  {canEdit(p) && <button type="button" className="btn sm primary" onClick={() => openItem(p)}>{p.status === 'draft' ? 'Finish and send' : p.status === 'rejected' ? 'Fix and send again' : 'Open'}</button>}
                  {live && !car && p.fulfilment === 'in_stock' && <button type="button" className="btn sm" onClick={() => setCounting(p)}>Change how many</button>}
                  {live && <button type="button" className="btn sm" onClick={() => setAvailability(p)}>{p.status === 'published' ? 'Mark sold out' : 'Back in stock'}</button>}
                  {(live || p.status === 'submitted') && !car && isEasy(p) && <button type="button" className="btn sm" onClick={() => open(`like-${p.id}`)}>Add one like this</button>}
                  {live && <details className="ap-item-more"><summary>More</summary><div>
                    <button type="button" className="btn sm" onClick={() => feature(p)}>{p.featured_in_store ? 'Stop showing first' : 'Show first in my shop'}</button>
                    <a className="btn sm" href={wa(`Hello ZaMarket, please change this product for me: ${p.name}. What to change: `)} target="_blank" rel="noreferrer">Ask to change price or details</a>
                  </div></details>}
                  {canEdit(p) && !car && <details className="ap-item-more"><summary>More</summary><div>
                    <button type="button" className="btn sm" onClick={() => setEdit(p)}>Full form</button>
                    <a className="btn sm" href={`/vendor/products/${p.id}/page`}>Design the page</a>
                  </div></details>}
                </div>
              </article>
            )
          })}
        </div>
      )}
      <div className="ap-help">
        <a className="btn" href={wa(`Hello ZaMarket, I need help adding a product. My shop: ${v.business_name}`)} target="_blank" rel="noreferrer">Get help on WhatsApp</a>
        <Link className="btn" to="/vendor/vehicles/new">Sell a car</Link>
      </div>
      {counting && <CountModal p={counting} onClose={() => setCounting(null)} onDone={() => { setCounting(null); reload() }} />}
      {edit && <ProductEditor product={edit} vendorMode={v.id} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload() }} />}
    </div>
  )
}

// How many are there? A seller who counts gets the listing taken down by
// itself when the last one goes, instead of having to remember.
function CountModal({ p, onClose, onDone }) {
  const toast = useToast()
  const [count, setCount] = useState(String(p.tracks_stock ? p.stock_available ?? 0 : 1))
  const [busy, setBusy] = useState(false)
  const save = async (track) => {
    setBusy(true)
    const { error } = await supabase.rpc('vendor_set_stock', { p_product: p.id, p_count: track ? Number(count) || 0 : 0, p_track: track })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast(!track ? 'Saved. Tap "Mark sold out" if you run out.' : Number(count) > 0 ? `${count} in stock. It shows as sold out by itself when they finish.` : 'Set to none')
    onDone()
  }
  return (
    <Modal title="How many do you have?" onClose={onClose}>
      <div className="stack">
        <p>{p.name}</p>
        <Count value={count} onChange={setCount} label="How many" min={0} />
        <button type="button" className="btn big primary" disabled={busy || count === ''} onClick={() => save(true)}>Save</button>
        <button type="button" className="btn big" disabled={busy} onClick={() => save(false)}>I always have it</button>
      </div>
    </Modal>
  )
}

const ACTIVE = ['pending', 'confirmed', 'payment_pending', 'paid', 'processing', 'ready_for_dispatch', 'customer_unreachable']
const STEP_LABEL = { new: 'Not started', preparing: 'Preparing', ready: 'Ready for collection', collected: 'Collected' }
const STEP_TONE = { new: 'warn', preparing: 'info', ready: 'ok', collected: 'ok' }

export function VendorOrders() {
  const v = useVendor()
  const toast = useToast()
  const [tab, setTab] = useState('todo')
  const { data, loading, reload } = useData(() => (v ? q(supabase.rpc('vendor_orders_list')) : Promise.resolve([])), [v?.id])
  if (!v) return <Empty title="No vendor profile" />
  if (loading || !data) return <Loading />
  const todo = data.filter((o) => ACTIVE.includes(o.status)).sort((a, b) => (a.needed_by || a.created_at).localeCompare(b.needed_by || b.created_at))
  const past = data.filter((o) => !ACTIVE.includes(o.status))
  const list = tab === 'todo' ? todo : past

  const step = async (item, status) => {
    const { error } = await supabase.rpc('vendor_set_item_status', { p_item: item.id, p_status: status })
    if (error) return toast(error.message, true)
    toast(status === 'ready' ? 'Marked ready — we will collect it' : 'Updated'); reload()
  }
  const requestCancel = async (orderId) => {
    const reason = window.prompt('Why should this order be cancelled?')
    if (!reason) return
    const { error } = await supabase.rpc('set_order_status', { p_order: orderId, p_status: 'cancelled', p_reason: reason })
    if (error) return toast(error.message, true)
    toast('Cancellation request sent to the marketplace team'); reload()
  }
  let lastDate = null

  return (
    <div className="stack">
      <div className="page-head"><div><h1>Order desk</h1><p>What to prepare and when. We confirm each order with the customer first; then you'll see their phone and address.</p></div></div>
      <Tabs tabs={[['todo', `To prepare (${todo.length})`], ['past', 'Past orders']]} value={tab} onChange={setTab} />
      {list.length === 0 ? <Empty title={tab === 'todo' ? 'Nothing to prepare right now' : 'No past orders yet'} /> : list.map((o) => {
        const dateKey = o.needed_by || null
        const header = tab === 'todo' && dateKey !== lastDate ? (lastDate = dateKey, <h3 key={`h-${o.order_id}`} className="desk-date">{dateKey ? `Needed ${niceDate(dateKey)}` : 'Ready-made items'}</h3>) : null
        const waiting = ['pending', 'customer_unreachable'].includes(o.status)
        return (
          <div key={o.order_id} className="stack-sm">
            {header}
            <div className="card stack-sm">
              <div className="between">
                <span><span className="strong">Order #{o.order_number}</span> <span className="small muted">{[o.area, o.district].filter(Boolean).join(', ')}</span></span>
                <Badge status={o.status} />
              </div>
              <div className="between small">
                <span><span className="strong">{o.customer}</span>{o.repeat > 0 && <span className="badge ok" style={{ marginLeft: 6 }}>Ordered from you {o.repeat} time{o.repeat > 1 ? 's' : ''} before</span>}</span>
              </div>
              {o.contact ? (
                <div className="contact-box small">
                  <a href={`tel:${o.contact.phone}`} className="strong">{o.contact.phone}</a>
                  {o.contact.address && <span>{o.contact.address}</span>}
                  {o.contact.instructions && <span className="muted">{o.contact.instructions}</span>}
                </div>
              ) : ACTIVE.includes(o.status) && <div className="tiny muted">Phone and address appear once we confirm the order.</div>}
              {waiting && tab === 'todo' && <div className="small warn">Waiting for us to confirm with the customer. Don't start yet.</div>}
              {o.items.map((it) => (
                <div key={it.id} className="desk-item">
                  <div className="between" style={{ alignItems: 'flex-start' }}>
                    <div>
                      <div className="strong">{it.quantity} × {it.name}</div>
                      {it.choices && Object.entries(it.choices).map(([k, val]) => <div key={k} className="small">{k === 'Time' ? 'Booked for' : k}: <span className="strong">{val}</span></div>)}
                      {it.note && <div className="small">Message: <span className="strong">“{it.note}”</span></div>}
                    </div>
                    <span className="money small">{money(it.line_total)}</span>
                  </div>
                  <div className="between">
                    <Badge tone={STEP_TONE[it.vendor_status]}>{STEP_LABEL[it.vendor_status] || it.vendor_status}</Badge>
                    {tab === 'todo' && !waiting && (
                      <div className="btn-row">
                        {it.vendor_status === 'new' && <button className="btn sm" onClick={() => step(it, 'preparing')}>Start preparing</button>}
                        {['new', 'preparing'].includes(it.vendor_status) && <button className="btn sm primary" onClick={() => step(it, 'ready')}>Mark ready</button>}
                        {it.vendor_status === 'ready' && <button className="btn sm ghost" onClick={() => step(it, 'preparing')}>Undo</button>}
                      </div>
                    )}
                  </div>
                </div>
              ))}
              {tab === 'todo' && (o.cancel_requested
                ? <span className="tiny muted">Cancellation requested — the team will review it.</span>
                : <button className="btn sm ghost" style={{ alignSelf: 'flex-start' }} onClick={() => requestCancel(o.order_id)}>Can't do this order? Request cancellation</button>)}
            </div>
          </div>
        )
      })}
    </div>
  )
}

export function VendorPayouts() {
  const v = useVendor()
  const [statement, setStatement] = useState(false)
  const { data: bonuses } = useData(() => v ? q(supabase.from('bonus_credits').select('*,order:orders(order_number)').eq('vendor_id', v.id).order('created_at', { ascending: false })) : Promise.resolve([]), [v?.id])
  const { data, loading } = useData(() => v ? q(supabase.from('settlements').select('*').eq('vendor_id', v.id).order('created_at', { ascending: false })) : Promise.resolve([]), [v?.id])
  if (!v) return <Empty title="No vendor profile" />
  if (loading) return <Loading />
  return (
    <div className="stack">
      <PayoutRequest who="vendor" />
      <section className="card"><h3 className="mb">Payments received</h3><p className="small muted mb">Each time ZaMarket pays you, a numbered statement is emailed to you and kept here. Tap PDF to download one.</p><Statements /></section>
      <div className="page-head">
        <div><h1>Payouts</h1><p>Created when an order is completed (Order ahead and We-buy-it-for-you sales: as soon as the buyer pays). Pending → Eligible → Approved → Paid.</p></div>
        <button className="btn" onClick={() => setStatement(!statement)}>{statement ? 'Back to the list' : 'Statement for a period'}</button>
      </div>
      {statement && <VendorStatement vendor={v} rows={data} />}
      <BonusList rows={bonuses} />
      <Table rows={data} empty="No payouts yet" cols={[
        { key: 'order', label: 'Order', render: (s) => `#${s.order_number ?? '—'}` },
        { key: 'gross', label: 'Sale', num: true, render: (s) => money(s.gross) },
        { key: 'marketplace_fee', label: 'Fee', num: true, render: (s) => money(s.marketplace_fee) },
        { key: 'net_payable', label: 'You receive', num: true, render: (s) => <span className="strong">{money(s.net_payable)}</span> },
        { key: 'status', label: 'Status', render: (s) => <Badge status={s.status} /> },
        { key: 'paid_at', label: 'Paid', render: (s) => date(s.paid_at) },
      ]} />
    </div>
  )
}


// The real colours, applied to a miniature of the shop, so a vendor can see
// what they are choosing instead of guessing from a square of colour.

// A seller names their own shelf: Cakes, Samosas, Savouries. These are theirs
// alone — the marketplace department a product is filed under for search is a
// separate thing and is set per product.
function Sections({ vendorId }) {
  const toast = useToast()
  const [list, setList] = useState([])
  const [adding, setAdding] = useState('')
  const [busy, setBusy] = useState(false)

  const load = () => {
    if (!vendorId) return
    supabase.from('store_sections').select('id,name,sort').eq('vendor_id', vendorId).order('sort')
      .then(({ data }) => setList(data || []))
  }
  useEffect(load, [vendorId])

  const commit = async (names) => {
    setBusy(true)
    const { error } = await supabase.rpc('save_sections', { p_vendor: vendorId, p_names: names })
    setBusy(false)
    if (error) return toast(error.message, true)
    load()
  }

  const add = () => {
    const nm = adding.trim()
    if (!nm) return
    if (list.some((x) => x.name.toLowerCase() === nm.toLowerCase())) return toast('You already have that one', true)
    setAdding('')
    commit([...list.map((x) => x.name), nm])
  }

  const remove = (name) => commit(list.filter((x) => x.name !== name).map((x) => x.name))

  const move = (i, dir) => {
    const next = [...list]
    const j = i + dir
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    commit(next.map((x) => x.name))
  }

  return (
    <section className="card stack-sm">
      <h3>Sections in your shop</h3>
      <p className="small muted">
        How you group your own things — Cakes, Samosas, Shirts, Shoes. Customers see everything at
        once and use these to narrow down. Each product is put in a section when you edit it.
      </p>

      {list.length > 0 && (
        <ul className="section-list">
          {list.map((x, i) => (
            <li key={x.id}>
              <span className="sec-name">{x.name}</span>
              <span className="sec-actions">
                <button className="btn sm ghost" disabled={busy || i === 0} onClick={() => move(i, -1)} aria-label={`Move ${x.name} up`}>↑</button>
                <button className="btn sm ghost" disabled={busy || i === list.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${x.name} down`}>↓</button>
                <button className="btn sm ghost" disabled={busy} onClick={() => remove(x.name)} aria-label={`Remove ${x.name}`}>Remove</button>
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="ob-row">
        <Input value={adding} onChange={setAdding} placeholder="Cakes" />
        <button type="button" className="btn" disabled={busy || !adding.trim()} onClick={add}>Add section</button>
      </div>
      <p className="tiny muted">
        Removing a section never removes products. Anything in it simply moves back to the main shelf.
      </p>
    </section>
  )
}

function ShopPreview({ colour, style, name }) {
  const vars = themeVars({ theme: { colour, style } })
  return (
    <div className="shop-preview" style={vars}>
      <div className="sp-head">
        <span className="sp-logo">{(name || 'S').slice(0, 1)}</span>
        <span className="sp-name">
          <b>{name}</b>
          <em>Lusaka · Open today</em>
        </span>
        <span className="sp-btn">Visit</span>
      </div>
      <div className="sp-grid">
        {[['Your product', 'K450'], ['Another one', 'K180'], ['And this', 'K990']].map(([t, pr]) => (
          <span className="sp-card" key={t}>
            <span className="sp-pic" />
            <span className="sp-t">{t}</span>
            <span className="sp-p">{pr}</span>
            <span className="sp-cta">Add to cart</span>
          </span>
        ))}
      </div>
    </div>
  )
}

export function VendorMarketing() {
  const v = useVendor()
  const toast = useToast()
  const [f, setF] = useState({ goal: '', promote: 'store', product_id: '', budget: '', audience: '', notes: '' })
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: val }))
  const { data, loading, reload } = useData(async () => v ? {
    store: await q(supabase.rpc('vendor_store_stats')),
    products: await q(supabase.from('products').select('id,name,slug,status').eq('vendor_id', v.id).eq('status', 'published').order('name')),
    requests: await q(supabase.from('ad_requests').select('*').eq('vendor_id', v.id).order('created_at', { ascending: false })),
    campaigns: await q(supabase.rpc('vendor_campaigns')),
  } : null, [v?.id])
  if (!v) return <Empty title="No vendor profile" />
  if (loading || !data) return <Loading />
  const base = `${window.location.origin}/${data.store.slug}`
  const submit = async (e) => {
    e.preventDefault()
    const { error } = await supabase.from('ad_requests').insert({ vendor_id: v.id, goal: f.goal, promote: f.promote, product_id: f.promote === 'product' ? f.product_id || null : null, budget: f.budget ? n(f.budget) : null, audience: f.audience || null, notes: f.notes || null })
    if (error) return toast(error.message, true)
    toast('Request sent to the ZaMarket marketing team'); setF({ goal: '', promote: 'store', product_id: '', budget: '', audience: '', notes: '' }); reload()
  }
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Share and advertise</h1><p>{AD_REQUESTS_ON ? 'Bring your own customers with your links, or ask our team to run ads for you.' : 'Bring your own customers with your links.'}</p></div></div>
      <div className="card stack-sm">
        <h3>Your links</h3>
        <p className="small muted">People who arrive through these links are credited to you, If they buy from another seller on ZaMarket, you earn a share of that too.</p>
        <div className="tiny muted">Your store</div>
        <CopyLine text={base} />
        {data.products.map((p) => (<div key={p.id}><div className="tiny muted">{p.name}</div><CopyLine text={`${base}/${p.slug}`} /></div>))}
      </div>
      {data.campaigns.length > 0 && (
        <div className="card stack-sm">
          <h3>Campaigns we're running for you</h3>
          {data.campaigns.map((c) => (
            <div key={c.id} className="vendor-campaign">
              <div className="between"><strong>{c.name}</strong><Badge status={c.status === 'ended' ? 'expired' : c.status} /></div>
              <div className="vc-stats">
                <span><strong>{c.visits}</strong>visits</span>
                <span><strong>{c.leads}</strong>leads</span>
                <span><strong>{c.engaged}</strong>interested</span>
                <span><strong>{c.orders}</strong>orders</span>
                <span><strong>{money(c.sales)}</strong>your sales</span>
                {Number(c.spend) > 0 && <span><strong>{money(c.spend)}</strong>ad spend</span>}
              </div>
              <div className="tiny muted">Link: {window.location.host}/go/{c.code}</div>
            </div>
          ))}
        </div>
      )}
      <ProposeGiveaway products={data.products} />
      {AD_REQUESTS_ON && <form onSubmit={submit} className="card stack">
        <h3>Ask us to run ads</h3>
        <Field label="What do you want to achieve?"><Input value={f.goal} onChange={set('goal')} placeholder="e.g. More cake orders for December" required /></Field>
        <Field label="What should we promote?"><Segmented options={[['store', 'My whole store'], ['product', 'One product']]} value={f.promote} onChange={set('promote')} /></Field>
        {f.promote === 'product' && <Field label="Product"><Select value={f.product_id} onChange={set('product_id')} options={data.products.map((p) => [p.id, p.name])} placeholder="Choose product" required /></Field>}
        <div className="form-grid">
          <Field label="Budget (K, optional)"><Input money value={f.budget} onChange={set('budget')} /></Field>
          <Field label="Who are your customers? (optional)"><Input value={f.audience} onChange={set('audience')} placeholder="e.g. Parents in Lusaka" /></Field>
        </div>
        <Field label="Anything else? (optional)"><Textarea value={f.notes} onChange={set('notes')} rows={2} /></Field>
        <button className="btn primary">Send request</button>
      </form>}
      {(AD_REQUESTS_ON || data.requests.length > 0) && <div className="stack-sm">
        <h3>Your requests</h3>
        {data.requests.length === 0 ? <p className="small muted">No requests yet.</p> : data.requests.map((r) => (
          <div key={r.id} className="card stack-sm">
            <div className="between"><span className="strong">{r.goal}</span><Badge status={{ new: 'pending', in_progress: 'processing', live: 'active', done: 'completed', declined: 'rejected' }[r.status]}>{title(r.status)}</Badge></div>
            <div className="tiny muted">Sent {date(r.created_at)}{r.budget ? ` · Budget ${money(r.budget)}` : ''}</div>
            {r.reply && <div className="small">ZaMarket: {r.reply}</div>}
          </div>
        ))}
      </div>}
    </div>
  )
}


// A seller offers one of their own products as a prize. It is a proposal:
// ZaMarket checks it and decides whether it opens, runs the draw and contacts
// the winner. The seller never sees entrants' phone numbers.
function ProposeGiveaway({ products }) {
  const toast = useToast()
  const v = useVendor()
  const [f, setF] = useState({ title: '', product_id: '', days: '10', note: '' })
  const [busy, setBusy] = useState(false)
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: val }))
  const { data: mine, reload } = useData(() => v
    ? q(supabase.from('giveaway_campaigns').select('slug,title,status,closes_at,prize_text').eq('vendor_id', v.id).order('created_at', { ascending: false }).limit(6))
    : Promise.resolve([]), [v?.id])

  const submit = async (e) => {
    e.preventDefault()
    if (!f.product_id) return toast('Choose the product you will give away', true)
    setBusy(true)
    const { error } = await supabase.rpc('propose_giveaway', {
      p_title: f.title, p_product: f.product_id, p_days: Number(f.days) || 10, p_note: f.note,
    })
    setBusy(false)
    if (error) return toast(error.message, true)
    toast('Sent to ZaMarket. We will check it and let you know.')
    setF({ title: '', product_id: '', days: '10', note: '' }); reload()
  }
  const withdraw = async (slug) => {
    const { error } = await supabase.rpc('withdraw_giveaway_proposal', { p_slug: slug })
    if (error) return toast(error.message, true)
    toast('Proposal withdrawn'); reload()
  }
  const LABEL = { draft: 'Waiting for ZaMarket', scheduled: 'Scheduled', live: 'Open now', closed: 'Entries closed', drawn: 'Winner drawn', fulfilled: 'Prize handed over', cancelled: 'Not running' }

  return (
    <div className="card stack">
      <div>
        <h3>Run a giveaway</h3>
        <p className="small muted">Give away one of your products and everyone who enters sees your shop. Entry is always free for customers. You provide the prize; ZaMarket runs the draw fairly, announces the winner and contacts them.</p>
      </div>
      {products.length === 0 ? (
        <p className="small muted">You need at least one product live in your shop to offer as a prize.</p>
      ) : (
        <form onSubmit={submit} className="stack-sm">
          <Field label="Prize"><Select value={f.product_id} onChange={set('product_id')} options={products.map((p) => [p.id, p.name])} placeholder="Choose one of your products" required /></Field>
          <Field label="Title" hint="For example: Win a chocolate birthday cake"><Input value={f.title} onChange={set('title')} required /></Field>
          <div className="form-grid">
            <Field label="How many days should it run?"><Select value={f.days} onChange={set('days')} options={[['7', '7 days'], ['10', '10 days'], ['14', '14 days']]} /></Field>
            <Field label="Anything we should know? (optional)"><Input value={f.note} onChange={set('note')} placeholder="e.g. For the December holidays" /></Field>
          </div>
          <button className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send to ZaMarket'}</button>
        </form>
      )}
      {(mine || []).length > 0 && (
        <div className="mini-table">
          {mine.map((g) => (
            <div key={g.slug} className="mini-row">
              <span className="grow"><strong>{g.title}</strong><span className="tiny muted">{g.prize_text} · {LABEL[g.status] || g.status}</span></span>
              {g.status === 'draft' && <button className="btn sm ghost" onClick={() => withdraw(g.slug)}>Withdraw</button>}
              {['live', 'closed', 'drawn', 'fulfilled'].includes(g.status) && <a className="btn sm" href={`/giveaways/${g.slug}`} target="_blank" rel="noreferrer">View</a>}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

// A vendor sets up their shopfront: logo, cover, tagline, what makes them good, hours.
export function VendorStore() {
  const v = useVendor()
  const toast = useToast()
  const { refresh } = useAuth()
  const [busy, setBusy] = useState('')
  const [f, setF] = useState(() => ({
    tagline: v?.tagline || '', about: v?.about || v?.description || '',
    logo_url: v?.logo_url || '', cover_url: v?.cover_url || '',
    store_delivery_message: v?.store_delivery_message || '',
    highlights_text: (v?.highlights || []).join('\n'),
    hours_text: (v?.opening_hours || []).map((h) => `${h.label}: ${h.hours}`).join('\n'),
    colour: v?.theme?.colour || 'pine',
    style: v?.theme?.style || 'clean',
  }))
  if (!v) return <Empty title="No vendor profile" />
  const set = (k) => (val) => setF((x) => ({ ...x, [k]: val }))

  const save = async () => {
    const row = {
      tagline: f.tagline.trim() || null,
      about: f.about.trim() || null,
      logo_url: f.logo_url || null,
      cover_url: f.cover_url || null,
      store_delivery_message: f.store_delivery_message.trim() || null,
      theme: { colour: f.colour, style: f.style },
      highlights: f.highlights_text.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 6),
      opening_hours: f.hours_text.split('\n').filter((l) => l.includes(':')).map((l) => {
        const [label, ...rest] = l.split(':')
        return { label: label.trim(), hours: rest.join(':').trim() }
      }),
    }
    const { error } = await supabase.from('vendors').update(row).eq('id', v.id)
    if (error) return toast(error.message, true)
    await refresh()
    toast('Your shop is updated')
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>My shopfront</h1><p>This is what a customer sees at {window.location.host}/{v.slug}. Fill it in properly and it looks like your own shop.</p></div>
        <div className="btn-row">
          <a className="btn" href={`/${v.slug}`} target="_blank" rel="noreferrer">View my shop</a>
          <button className="btn primary" onClick={save}>Save</button>
        </div>
      </div>

      <section className="card form-grid">
        <div className="span photo-help">
          <strong>Photos are cleaned up for you</strong> — squared, centred and brightened. Use a clear logo and a wide photo of your work or your place.
          <ul>{PHOTO_TIPS.slice(0, 3).map((t) => <li key={t}>{t}</li>)}</ul>
        </div>
        <Field label="Logo or profile picture">
          <div className="photo-pick">
            {f.logo_url ? <img src={f.logo_url} alt="" /> : <span className="photo-empty">No logo</span>}
            <PhotoUpload label="Choose" onDone={set('logo_url')} />
          </div>
        </Field>
        <Field label="Cover photo" hint="Wide photo across the top of your shop">
          <div className="photo-pick">
            {f.cover_url ? <img src={f.cover_url} alt="" /> : <span className="photo-empty">No cover</span>}
            <PhotoUpload label="Choose" onDone={set('cover_url')} />
          </div>
        </Field>
        <Field label="One line about your shop" hint="e.g. Home-baked cakes for birthdays and weddings" span>
          <Input value={f.tagline} onChange={set('tagline')} maxLength={90} />
        </Field>
        <Field label="Store delivery message" hint="Optional. Appears under the product count in your shop banner. For example: Delivery in Zambia, or Free delivery in Lusaka. Only promise what ZaMarket can fulfil; this does not change checkout delivery fees." span>
          <Input value={f.store_delivery_message} onChange={set('store_delivery_message')} maxLength={140} placeholder="E.g. Delivery available in Lusaka" />
          {f.store_delivery_message.trim() && <p className="tiny muted">Your banner will say: {f.store_delivery_message.trim()}</p>}
        </Field>
        <Field label="What makes you good" hint="One per line, up to six. Shown as tags." span>
          <Textarea value={f.highlights_text} onChange={set('highlights_text')} rows={3} placeholder={'Baked fresh to order\nDelivery in Lusaka\nCustom designs welcome'} />
        </Field>
        <Field label="When you work" hint="One per line, e.g. Mon–Fri: 08:00 – 17:00" span>
          <Textarea value={f.hours_text} onChange={set('hours_text')} rows={3} placeholder={'Mon–Fri: 08:00 – 17:00\nSaturday: 09:00 – 13:00'} />
        </Field>

        <div className="span"><Sections vendorId={v.id} /></div>

        <Field label="Your colour" hint="This is the background of your whole shop page. The writing and prices are adjusted automatically so they stay easy to read on whichever you pick." span>
          {['Dark', 'Light'].map((group) => (
            <div key={group} className="theme-group">
              <span className="tiny muted">{group}</span>
              <div className="swatches">
                {THEMES.filter((t) => t.group === group).map((t) => (
                  <button type="button" key={t.key} className={`swatch ${f.colour === t.key ? 'on' : ''}`}
                    onClick={() => set('colour')(t.key)} title={t.note}>
                    <span className="sw-view" style={{ background: t.bg }}>
                      <em style={{ background: t.brand }} />
                      <i style={{ background: readableOn(t.bg), opacity: 0.55 }} />
                      <i style={{ background: readableOn(t.bg), opacity: 0.3, width: '58%' }} />
                    </span>
                    <span className="tiny">{t.name}</span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </Field>
        <Field label="How much colour" span>
          <div className="chips wrap">
            {STYLES.map((st) => <button type="button" key={st.key} className={`chip ${f.style === st.key ? 'on' : ''}`} onClick={() => set('style')(st.key)} title={st.note}>{st.name}</button>)}
          </div>
          <p className="tiny muted">{(STYLES.find((x) => x.key === f.style) || STYLES[0]).note}</p>
        </Field>
        <Field label="How it will look" span>
          <ShopPreview colour={f.colour} style={f.style} name={f.business_name || 'Your shop'} />
        </Field>
        <Field label="About your shop" hint="A short paragraph. Who you are, how long you have done this, what you care about." span>
          <Textarea value={f.about} onChange={set('about')} rows={4} />
        </Field>
        <div className="span"><button className="btn primary" onClick={save}>Save my shopfront</button></div>
      </section>
    </div>
  )
}


// How many people actually looked, and what came of it.
function VendorTraffic() {
  const from = new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10)
  const to = new Date().toISOString().slice(0, 10)
  const { data, loading, error } = useData(() => q(supabase.rpc('vendor_traffic', { p_from: from, p_to: to })), [])
  if (error || loading || !data || data.hidden) return null
  const t = data
  return (
    <section className="card stack-sm">
      <h3>Who visited, last 30 days</h3>
      <div className="mini-stats">
        <div><b>{t.store_views}</b><span>opened your shop</span></div>
        <div><b>{t.product_views}</b><span>opened a product</span></div>
        <div><b>{t.orders}</b><span>ordered</span></div>
        <div><b>{money(t.sales)}</b><span>completed sales</span></div>
      </div>
      {(t.top || []).length > 0 && (
        <div className="mini-table">
          {t.top.map((x) => <div key={x.name} className="mini-row"><span className="grow">{x.name}</span><span><b>{x.views}</b> views</span></div>)}
        </div>
      )}
      <p className="tiny muted">Visits are counted per day, without recording anything about the person.</p>
    </section>
  )
}


// What a vendor can hand to their accountant: what sold, what we kept, what they get.
function VendorStatement({ vendor, rows }) {
  const [from, setFrom] = useState(new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10))
  const [to, setTo] = useState(new Date().toISOString().slice(0, 10))
  const inRange = (rows || []).filter((r) => {
    const d = (r.created_at || '').slice(0, 10)
    return d >= from && d <= to
  })
  const sum = (k) => inRange.reduce((t, r) => t + Number(r[k] || 0), 0)
  const paid = inRange.filter((r) => r.status === 'paid')

  return (
    <div className="stack">
      <div className="card form-grid no-print">
        <Field label="From"><Input type="date" value={from} onChange={setFrom} /></Field>
        <Field label="To"><Input type="date" value={to} onChange={setTo} /></Field>
      </div>
      <Statement
        kind="vendor"
        id={`SET-${from.replace(/-/g, '')}`}
        who={vendor.business_name}
        period={{ from, to }}
        status={inRange.length === 0 ? 'Nothing in this period' : paid.length === inRange.length ? 'All paid' : `${paid.length} of ${inRange.length} paid`}
        lines={[
          { label: 'Completed orders', sub: `${inRange.length} in this period`, amount: sum('gross') },
          { label: 'Marketplace fee', deduct: true, amount: sum('marketplace_fee') },
          ...(sum('reseller_commission') > 0 ? [{ label: 'Affiliate commission', deduct: true, amount: sum('reseller_commission') }] : []),
          ...(sum('adjustments') ? [{ label: 'Adjustments', deduct: true, amount: sum('adjustments') }] : []),
        ]}
        totals={[
          { label: 'Already paid to you', amount: paid.reduce((t, r) => t + Number(r.net_payable || 0), 0) },
          { label: 'Net settlement', amount: sum('net_payable'), strong: true },
        ]}
        note="Fees are taken from each completed order. Cancelled and refunded orders are not included. Customer details are never shown on a statement."
      />
    </div>
  )
}


export function VendorStudio() {
  const v = useVendor()
  if (!v) return <Empty title="No vendor profile" />
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Creative Studio</h1><p>Make a price list from what you already sell. No typing, no design work.</p></div>
      </div>
      <CreativeStudio vendorId={v.id} vendor={v} />
    </div>
  )
}
