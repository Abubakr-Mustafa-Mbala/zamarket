import { suggestProductSeo } from '../../lib/productDiscovery'
import { PRODUCT_WORD } from '../../lib/statuses'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useOpenParam } from '../../lib/useOpenParam'
import { supabase, q } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { money, pct, slugify, n, title } from '../../lib/format'
import { margin, markup, priceFromMargin, priceFromMarkup, unitEconomics, light } from '../../lib/economics'
import { useDepartments } from '../../lib/departments'
import VendorMath from '../../components/VendorMath'
import PriceMaths, { WakalaMaths } from '../../components/PriceMaths'
import PhotoUpload from '../../components/PhotoUpload'
import NameHelp from '../../components/NameHelp'
import ProductPreview from '../../components/ProductPreview'
import ProductReview from '../../components/ProductReview'
import CreativeStudio from '../shared/CreativeStudio'
import { Badge, Table, Loading, Modal, Field, Input, Select, Textarea, Segmented, Breakdown, Light, useToast, Tabs } from '../../components/ui'

export const effectiveCost = (p) => (p.cost_override != null ? n(p.cost_override) : p.landed_units > 0 ? n(p.landed_cost_total) / p.landed_units : 0)

export default function Products() {
  const nav = useNavigate()
  const DEPARTMENTS = useDepartments()
  const { advanced, settings, isStaff, isFounder, seesMoney, isMarketer } = useAuth()
  const [edit, setEdit] = useState(null)
  const [tab, setTab] = useState('founder')
  const { data, loading, error, reload } = useData(() => q(supabase.from('products').select('*,vendor:vendors(business_name)').order('created_at', { ascending: false })).then((rows) => (rows || []).filter((p) => !p.lunch_only)), [])
  // a notification's link: open that listing
  useOpenParam(!!data, (id) => {
    const p = (data || []).find((x) => x.id === id)
    if (!p) return
    if (p.offering_type === 'vehicle') nav(`/admin/vehicles/${p.id}`)
    else setEdit(p)
  })
  // Cars (and anything else) ZaMarket lists for an owner are not ours: they
  // never sit under "Our products" and never count as our stock.
  const forOthers = (p) => p.owner_type === 'founder' && (p.offering_type === 'vehicle' || !!p.third_party_owner)
  const listed = (data || []).filter(forOthers)
  const rows = (data || []).filter((p) => (tab === 'founder' ? p.owner_type === 'founder' && !forOthers(p) : tab === 'listed' ? forOthers(p) : tab === 'vendor' ? p.owner_type === 'vendor' && p.status !== 'submitted' : p.status === 'submitted'))
  const submitted = (data || []).filter((p) => p.status === 'submitted').length
  const needsContent = (data || []).filter(p => !p.name?.trim() || !p.description?.trim() || !(Array.isArray(p.images) && p.images.length) || !(Number(p.price) > 0))
  const [qualityOnly, setQualityOnly] = useState(false)
  const visibleRows = qualityOnly ? rows.filter(p => needsContent.some(item => item.id === p.id)) : rows

  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Products</h1><p>{seesMoney ? 'What we sell, what it really costs, and what\'s left.' : 'What we sell. Add new listings and make every one clear, honest and well photographed.'}</p></div>
        <div className="btn-row">
          {isFounder && <SampleButton onDone={reload} />}
          <Link className="btn" to="/admin/vehicles/new">List a vehicle</Link>
          <button className="btn primary" onClick={() => setEdit({ owner_type: 'founder', status: 'draft', benefits: [], images: [], faqs: [] })}>Add product</button>
        </div>
      </div>
      <Tabs tabs={[['founder', 'Our products'], ['listed', `Listed for owners${listed.length ? ` (${listed.length})` : ''}`], ['vendor', 'Vendor products'], ['review', isMarketer ? `Waiting for the founder${submitted ? ` (${submitted})` : ''}` : `To review${submitted ? ` (${submitted})` : ''}`]]} value={tab} onChange={setTab} />
      {tab === 'listed' && <p className="small muted">Vehicles and items we list for people who have not joined as sellers. They belong to the owner: ZaMarket only earns the agreed fee when one sells, so they are never counted as our stock or our money. Tap one to set whose it is.</p>}
      <div className="card between" style={{ gap: 12, flexWrap: 'wrap' }}>
        <div><strong>Listing quality check</strong><p className="muted small">{needsContent.length} products may need a title, description, image, or valid price.</p></div>
        <label className="small"><input type="checkbox" checked={qualityOnly} onChange={e => setQualityOnly(e.target.checked)} /> Show incomplete listings only</label>
      </div>
      {error && <div className="card" role="alert">Unable to load product records. <button className="btn" onClick={reload}>Retry</button></div>}
      {loading ? <Loading /> : !error && (
        <Table
          rows={visibleRows}
          onRow={(p) => (p.offering_type === 'vehicle' ? nav(`/admin/vehicles/${p.id}`) : setEdit(p))}
          empty={tab === 'review' ? (isMarketer ? 'Nothing waiting for the founder' : 'No vendor products waiting for review') : 'No products yet'}
          cols={[
            { key: 'name', label: 'Product', render: (p) => <div className="pr-row">{p.images?.[0] ? <img className="pr-row-thumb" src={p.images[0]} alt="" loading="lazy" /> : <span className="pr-row-thumb empty" aria-hidden>?</span>}<div><div className="strong">{p.name}</div><div className="tiny muted">{p.vendor?.business_name || p.category || ''}</div>{['suspended', 'rejected'].includes(p.status) && p.rejection_reason && <div className="tiny bad">{p.rejection_reason}</div>}</div></div> },
            { key: 'status', label: 'Status', render: (p) => <Badge status={p.status}>{PRODUCT_WORD[p.status]}</Badge> },
            { key: 'price', label: 'Price', num: true, render: (p) => money(p.price) },
            ...(tab === 'founder' && seesMoney ? [
              { key: 'cost', label: 'Cost', num: true, render: (p) => money(effectiveCost(p)) },
              { key: 'margin', label: 'Margin', num: true, render: (p) => { const m = margin(p.price, effectiveCost(p)); return <span className={m < n(settings.target_margin_pct) ? 'warn' : 'ok'}>{pct(m)}</span> } },
              { key: 'stock', label: 'Stock', num: true, render: (p) => <span className={p.stock_available <= 3 ? 'warn' : ''}>{p.stock_available}</span> },
            ] : []),
            ...(tab === 'founder' && !seesMoney ? [
              { key: 'stock', label: 'Stock', num: true, render: (p) => <span className={p.stock_available <= 3 ? 'warn' : ''}>{p.stock_available}</span> },
            ] : []),
            ...(tab === 'listed' && seesMoney ? [
              { key: 'owner', label: 'Owner', render: (p) => p.third_party_owner ? p.third_party_owner : <span className="warn">Not set</span> },
              { key: 'fee', label: 'Our fee', num: true, render: (p) => (p.deal_fee_pct != null ? `${n(p.deal_fee_pct)}%` : '—') },
            ] : []),
          ]}
        />
      )}
      {edit && <ProductEditor product={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload() }} />}
    </div>
  )
}

function SampleButton({ onDone }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const run = async (fn) => {
    setBusy(true)
    const { data, error } = await supabase.rpc(fn)
    setBusy(false)
    if (error) return toast(error.message, true)
    toast(fn === 'create_samples'
      ? (data.created ? `${data.created} example offerings added` : 'The examples are already there')
      : `${data.removed} examples removed`)
    onDone()
  }
  return (
    <div className="btn-row">
      <button className="btn" disabled={busy} onClick={() => run('create_samples')}>Add 5 examples</button>
      <button className="btn ghost sm" disabled={busy} onClick={() => { if (window.confirm('Remove the example offerings? Any with real orders are kept.')) run('remove_samples') }}>Remove</button>
    </div>
  )
}

const SCHEDULED = ['made_to_order', 'service']

export function ProductEditor({ product, onClose, onDone, vendorMode }) {
  // When the marketplace prices from the vendor's take-home, the vendor types
  // what they want to earn rather than what the shopper pays.
  const takeHomePricing = useAuth().settings?.pricing_mode !== 'shelf'
  // The seller's own shelf sections, so a product can be filed where it belongs.
  const [sections, setSections] = useState([])
  useEffect(() => {
    if (!vendorMode) return
    supabase.from('store_sections').select('id,name,sort').eq('vendor_id', vendorMode).order('sort')
      .then(({ data }) => setSections(data || []))
  }, [vendorMode])
  const { profile: me } = useAuth()
  const vendorProfile = me?.partner || null
  const DEPARTMENTS = useDepartments()
  const toast = useToast()
  const { settings, advanced, user, isStaff, isMarketer } = useAuth()
  // Order ahead and We buy it for you are for sellers ZaMarket trusts (it pays
  // them when the buyer pays and guarantees the buyer's refund).
  const aheadBlocked = !isStaff && !!vendorProfile && !vendorProfile.ahead_allowed
  const [p, setP] = useState({ ...product, benefits_text: (product.benefits || []).join('\n'), images_text: (product.images || []).join('\n'), faqs_text: (product.faqs || []).map((f) => `${f.q} | ${f.a}`).join('\n'), seo_title: product.page?.seo?.title || '', seo_description: product.page?.seo?.description || '', fulfilment: product.fulfilment || 'in_stock', lead_time_days: product.lead_time_days ?? 0, time_slots_text: (product.time_slots || []).join(', '), service_location: product.service_location || 'at_seller', slot_capacity: product.slot_capacity ?? 1, order_days: product.order_days || [], wakala_cost: product.wakala_cost ?? (product.fulfilment === 'wakala' && product.price != null ? Math.max(0, Number(product.price) - Number(product.wakala_fee || 0)) : ''), wakala_take: product.fulfilment === 'wakala' && product.owner_type === 'vendor' && product.vendor_price != null ? Math.max(0, Number(product.vendor_price) - Number(product.wakala_cost ?? (Number(product.price) - Number(product.wakala_fee || 0)))) : '', options_text: (product.options || []).map((o) => `${o.name}: ${(o.choices || []).join(', ')}`).join('\n') })
  const [calc, setCalc] = useState({ mode: 'markup', value: settings.target_markup_pct ?? 50 })
  const [uploading, setUploading] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [view, setView] = useState('edit')
  const [deciding, setDeciding] = useState(false)
  const set = (k) => (v) => setP((c) => ({ ...c, [k]: v }))
  const cost = effectiveCost(p)
  // A seller's item, whoever is editing it: the seller types what they keep.
  const sellerItem = Boolean(vendorMode) || p.owner_type === 'vendor'
  const isNew = !p.id
  const listingChecks = [
    { label: 'A clear product name', done: Boolean(p.name?.trim()), tip: 'Use words buyers would search for, including brand or model when relevant.' },
    { label: 'A browsing department', done: Boolean(p.category), tip: 'Choose the closest department so customers can find it.' },
    { label: 'A valid price', done: Number(takeHomePricing && vendorMode ? p.vendor_price : p.price) > 0, tip: 'Enter the amount you want to receive or the selling price shown.' },
    { label: 'A helpful description', done: (p.description || '').trim().length >= 30, tip: 'Explain the condition, specifications, size and what is included.' },
    ...(p.fulfilment === 'salam' ? [
      { label: 'Exact description for order ahead', done: (p.salam_spec || '').trim().length >= 20, tip: 'Type, brand or model, size, colour, quantity and what is in the box, so there is no doubt what the buyer gets.' },
      { label: 'Delivery days after payment', done: Number(p.salam_days) > 0, tip: 'A definite number of days, so the buyer gets a fixed date.' },
      { label: 'You commit to deliver', done: Boolean(p.salam_commit), tip: 'Tick that you will deliver even if your supplier fails.' },
    ] : []),
    ...(p.fulfilment === 'wakala' ? [{ label: 'Item cost and your fee', done: Number(p.wakala_cost) > 0 && Number(sellerItem ? p.wakala_take : p.wakala_fee) > 0, tip: 'The real price of the item from your supplier, and your fee for buying it.' }] : []),
    { label: 'At least one real product photo', done: Boolean((p.images_text || '').trim()), tip: 'Upload a clear photo of the actual item, not a misleading stock photo.' },
  ]
  const completedChecks = listingChecks.filter((check) => check.done).length

  // A seller's wakala price is worked out by the database; use the saved one
  // until it is saved again. ZaMarket's own is simply cost + fee.
  const wakalaPrice = p.fulfilment !== 'wakala' ? null : sellerItem ? (Number(product.price) || null) : (n(p.wakala_cost) + n(p.wakala_fee)) || null
  const econ = useMemo(() => unitEconomics({
    // We buy it for you: the item money is passed through, so the cost is the
    // item (ZaMarket's own) or everything paid out to the seller (a seller's).
    price: wakalaPrice ?? p.price, productCost: p.fulfilment === 'wakala' ? (sellerItem ? n(p.wakala_cost) + n(p.wakala_take) : n(p.wakala_cost)) : cost, packaging: p.packaging_cost ?? settings.default_packaging_cost, paymentFeePct: settings.payment_fee_pct,
    commissionPct: p.commission_type === 'pct' ? p.commission_value : p.commission_type === 'flat' ? 0 : settings.default_commission_pct,
    commissionFlat: p.commission_type === 'flat' ? p.commission_value : null,
    marketplaceFeePct: p.owner_type === 'vendor' && p.fulfilment !== 'wakala' ? settings.marketplace_fee_pct : 0, minProfit: settings.min_profit_per_unit,
  }), [p.price, cost, p.packaging_cost, p.commission_type, p.commission_value, p.owner_type, p.fulfilment, p.wakala_cost, p.wakala_take, wakalaPrice, sellerItem, settings])
  const lt = light(econ.netMargin, econ.netProfit, settings)
  const suggested = calc.mode === 'margin' ? priceFromMargin(cost, calc.value) : priceFromMarkup(cost, calc.value)

  const save = async (status, extra = {}) => {
    const row = {
      name: p.name, slug: p.slug || slugify(p.name), category: p.category || null, description: p.description || null,
      benefits: p.benefits_text.split('\n').map((s) => s.trim()).filter(Boolean),
      images: p.images_text.split('\n').map((s) => s.trim()).filter(Boolean),
      faqs: p.faqs_text.split('\n').filter((l) => l.includes('|')).map((l) => { const [qq, a] = l.split('|'); return { q: qq.trim(), a: (a || '').trim() } }),
      price: n(p.price), normal_price: p.normal_price === '' || p.normal_price == null ? null : n(p.normal_price),
      vendor_price: p.vendor_price === '' || p.vendor_price == null ? null : n(p.vendor_price),
      section_id: p.section_id || null,
      cost_override: p.cost_override === '' || p.cost_override == null ? null : n(p.cost_override),
      packaging_cost: p.packaging_cost === '' || p.packaging_cost == null ? null : n(p.packaging_cost),
      commission_type: p.commission_type || null, commission_value: p.commission_type ? n(p.commission_value) : null,
      fulfilment: p.fulfilment || 'in_stock',
      // Selling what is not in stock yet: only the details of the chosen way are sent.
      salam_days: p.fulfilment === 'salam' ? Math.max(1, parseInt(p.salam_days) || 0) || null : null,
      salam_spec: p.fulfilment === 'salam' ? (p.salam_spec || '').trim() || null : null,
      salam_commit: p.fulfilment === 'salam' ? Boolean(p.salam_commit) : false,
      // We buy it for you: the database works out the price. A seller sends the
      // item cost and what they keep (as their amount); ZaMarket sends the fee.
      wakala_cost: p.fulfilment === 'wakala' ? n(p.wakala_cost) : null,
      ...(p.fulfilment === 'wakala' ? (sellerItem
        ? { vendor_price: n(p.wakala_cost) + Math.max(0, n(p.wakala_take)) }
        : { wakala_fee: Math.max(0, n(p.wakala_fee)), price: n(p.wakala_cost) + Math.max(0, n(p.wakala_fee)) }) : {}),
      lead_time_days: SCHEDULED.includes(p.fulfilment) ? Math.max(0, parseInt(p.lead_time_days) || 0) : 0,
      order_days: SCHEDULED.includes(p.fulfilment) && p.order_days?.length && p.order_days.length < 7 ? p.order_days : null,
      daily_limit: SCHEDULED.includes(p.fulfilment) && p.daily_limit ? Math.max(1, parseInt(p.daily_limit)) : null,
      time_slots: p.fulfilment === 'service' ? (p.time_slots_text || '').split(',').map((t) => t.trim()).filter(Boolean) : null,
      slot_capacity: p.fulfilment === 'service' ? Math.max(1, parseInt(p.slot_capacity) || 1) : 1,
      service_location: p.fulfilment === 'service' ? p.service_location || 'at_seller' : null,
      duration_text: p.fulfilment === 'service' ? (p.duration_text || '').trim() || null : null,
      options: p.options_text.split('\n').filter((l) => l.includes(':')).map((l) => { const [name, rest] = l.split(':'); return { name: name.trim(), choices: rest.split(',').map((c) => c.trim()).filter(Boolean) } }).filter((o) => o.name && o.choices.length),
      note_label: (p.note_label || '').trim() || null,
      page: { ...(p.page || {}), seo: { title: (p.seo_title || '').trim() || null, description: (p.seo_description || '').trim() || null } },
      status: status || (vendorMode && !['draft', 'submitted'].includes(p.status) ? 'draft' : p.status), rejection_reason: p.rejection_reason || null,
      ...extra,
    }
    if (isNew) { row.owner_type = vendorMode ? 'vendor' : 'founder'; row.created_by = user.id; if (vendorMode) row.vendor_id = vendorMode }
    // The manager never sends money fields: commission, costs and the seller's take are the founder's.
    if (isMarketer) {
      for (const k of ['vendor_price', 'cost_override', 'packaging_cost', 'commission_type', 'commission_value', 'wakala_cost', 'wakala_fee']) delete row[k]
      if (p.owner_type === 'vendor') delete row.price
      if (!['draft', 'submitted', 'out_of_stock', 'published'].includes(row.status) || (row.status === 'published' && !['published', 'out_of_stock'].includes(product.status))) row.status = isNew ? 'draft' : product.status
    }
    if (aheadBlocked && ['salam', 'wakala'].includes(row.fulfilment) && row.fulfilment !== product.fulfilment) return toast('Order ahead and We buy it for you are for sellers ZaMarket has approved for them. Choose On request for now, or WhatsApp ZaMarket on 096 189 0260 to ask.', true)
    if (row.fulfilment === 'salam' && p.offering_type === 'vehicle') return toast('A car is one particular item, so it cannot be sold as order ahead. Use "We buy it for you" or "On request".', true)
    const res = isNew ? await supabase.from('products').insert(row) : await supabase.from('products').update(row).eq('id', p.id)
    if (res.error) return toast(res.error.message, true)
    toast({ published: 'Live in the marketplace', submitted: isMarketer ? 'Sent to the founder to set the commission and put it live' : 'Sent for review', suspended: 'On hold. Hidden from shoppers.', rejected: 'Sent back to the seller' }[status] || 'Saved')
    onDone()
  }

  // A product that has never been ordered is removed outright. One that has
  // is taken off the site but kept, because orders, settlements and stock
  // counts already refer to it. The database decides which, and says so.
  const remove = async () => {
    const sure = window.confirm(
      `Remove "${p.name}"?\n\nIf it has never been ordered it will be deleted. `
      + 'If it already appears in orders or stock records it will be taken off '
      + 'the site and kept in the books instead.')
    if (!sure) return
    setRemoving(true)
    const { data, error } = await supabase.rpc('delete_product', { p_id: p.id })
    setRemoving(false)
    if (error) return toast(error.message, true)
    toast(data?.message || 'Done')
    onDone()
  }

  return (
    <Modal title={isNew ? 'New product' : p.name} onClose={onClose} wide>
      <div className="pp-tabs" role="tablist" aria-label="Edit or preview">
        <button type="button" role="tab" aria-selected={view === 'edit'} className={view === 'edit' ? 'on' : ''} onClick={() => setView('edit')}>Details</button>
        <button type="button" role="tab" aria-selected={view === 'preview'} className={view === 'preview' ? 'on' : ''} onClick={() => setView('preview')}>Preview</button>
      </div>
      {view === 'preview' && (
        <div className="stack">
          <ProductPreview draft={p} vendorName={vendorMode ? vendorProfile?.business_name : p.vendor?.business_name} takeHome={vendorMode && takeHomePricing} />
          <button type="button" className="btn" onClick={() => setView('edit')}>Back to the details</button>
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); save() }} className="stack" hidden={view !== 'edit'}>
        {!isNew && !vendorMode && isStaff && p.owner_type === 'vendor' && (
          <ProductReview p={p} images={p.images_text.split('\n').map((x) => x.trim()).filter(Boolean)} busy={deciding}
            onDecide={async (status, reason) => { setDeciding(true); await save(status, { rejection_reason: reason }); setDeciding(false) }} />
        )}
        {vendorMode && <section className="card flat stack-sm vendor-listing-guide" aria-label="Product listing checklist">
          <div className="between"><h3>Get your listing ready</h3><strong>{completedChecks} of {listingChecks.length}</strong></div>
          <progress value={completedChecks} max={listingChecks.length} style={{ width: '100%', accentColor: 'var(--accent, #14856b)' }} aria-label="Listing completeness" />
          <p className="small muted">Complete these essentials before sending your product for review. You can save a draft at any time.</p>
          <ul className="vendor-listing-checks">{listingChecks.map((check) => <li key={check.label} className={check.done ? 'is-complete' : ''}>
            <span aria-hidden="true">{check.done ? '✓' : '○'}</span><span><strong>{check.label}</strong><small>{check.tip}</small></span>
          </li>)}</ul>
        </section>}
        <div className="form-grid">
          <Field label="Name" span hint="Say what it is, then one detail. For example: Chocolate birthday cake, 2 kg">
            <Input value={p.name} onChange={set('name')} required />
            <NameHelp name={p.name} category={p.category} description={p.description} onUse={set('name')} />
          </Field>
          <Field label="Department" hint="Where it appears when people browse ZaMarket">
            <Select value={p.category} onChange={set('category')} options={DEPARTMENTS.map((d) => d.name)} placeholder="Choose" />
          </Field>
          {vendorMode && (
            <Field label="Section in your shop" hint={sections.length ? 'Your own grouping' : 'Add sections on your shopfront page first'}>
              <Select value={p.section_id || ''} onChange={set('section_id')} placeholder="Not in a section"
                options={sections.map((x) => [x.id, x.name])} />
            </Field>
          )}
          <Field label="Status">{vendorMode || isMarketer ? <Badge status={p.status}>{PRODUCT_WORD[p.status]}</Badge> : <Select value={p.status} onChange={set('status')} options={['draft', 'submitted', 'approved', 'published', 'rejected', 'out_of_stock', 'suspended']} />}</Field>
          {p.fulfilment === 'wakala' ? (
            <Field label="Selling price" hint="Worked out from the item cost and the fee in “How is it sold?” below.">
              <Input value={sellerItem ? 'Shown below as you type' : money((Number(p.wakala_cost) || 0) + (Number(p.wakala_fee) || 0))} readOnly disabled />
            </Field>
          ) : vendorMode && takeHomePricing ? (
            <Field label="What you want to receive" span
              hint="Type what you want in your pocket for one of these. ZaMarket works out the price the customer pays.">
              <Input money value={p.vendor_price} onChange={set('vendor_price')} required />
              <PriceMaths take={p.vendor_price} />
            </Field>
          ) : (
            <Field label="Selling price"><Input money value={p.price} onChange={set('price')} required /></Field>
          )}
          <Field label="Normal price (to show savings)"><Input money value={p.normal_price} onChange={set('normal_price')} /></Field>
          <Field label="Description" span><Textarea value={p.description} onChange={set('description')} rows={4} /></Field>
          <Field label="Benefits (one per line)" span><Textarea value={p.benefits_text} onChange={set('benefits_text')} rows={3} /></Field>
          <Field label="Photos" span>
            <div className="row">
              {p.images_text.split('\n').filter(Boolean).map((src) => (
                <div key={src} style={{ position: 'relative' }}>
                  <img src={src} alt="" className="thumb" />
                  <button type="button" className="btn sm" style={{ position: 'absolute', top: -6, right: -6, padding: '0 6px' }} aria-label="Remove photo" onClick={() => set('images_text')(p.images_text.split('\n').filter((x) => x && x !== src).join('\n'))}>✕</button>
                </div>
              ))}
              <PhotoUpload multiple about={{ category: p.category, offeringType: p.offering_type, fulfilment: p.fulfilment }} onDone={(url) => set('images_text')([...p.images_text.split('\n').filter(Boolean), url].join('\n'))} className="btn" />
            </div>
          </Field>
          <Field label="FAQs (one per line: question | answer)" span><Textarea value={p.faqs_text} onChange={set('faqs_text')} rows={2} /></Field>
          <div className="span card flat stack-sm">
            <h3>How it looks on Google and WhatsApp</h3>
            <button type="button" className="btn sm" onClick={() => { const suggestion = suggestProductSeo(p); set('seo_title')(suggestion.title); set('seo_description')(suggestion.description) }}>Suggest search title and description</button>
            <p className="tiny muted">Suggestions use only your entered product details. Review before saving; no AI service is called.</p>
            <p className="small muted">Leave these empty and we write them for you from the name and price. Fill them in when you want to target what people actually search.</p>
            <Field label="Search title" hint="About 60 characters. Put the words people type first, e.g. 'Solar lamp Lusaka — rechargeable, 12 hours'">
              <Input value={p.seo_title} onChange={set('seo_title')} maxLength={70} />
            </Field>
            <Field label="Search description" hint="About 150 characters. Say what it is, the price, and that you deliver in Lusaka.">
              <Textarea value={p.seo_description} onChange={set('seo_description')} rows={2} maxLength={170} />
            </Field>
            <div className="serp">
              <div className="serp-url">{window.location.host}{p.slug ? `/p/${p.slug}` : '/p/...'}</div>
              <div className="serp-title">{p.seo_title || `${p.name || 'Product name'} — ${money(p.price || 0)} | ZaMarket Lusaka`}</div>
              <div className="serp-desc">{p.seo_description || `Buy ${p.name || 'this'} in Lusaka for ${money(p.price || 0)}. Delivery in Lusaka District, other areas arranged.${['salam', 'wakala'].includes(p.fulfilment) ? '' : p.fulfilment === 'request' ? ' Request it free; we tell you when it arrives.' : ' Pay when you receive it.'}`}</div>
            </div>
          </div>
          <div className="span card flat stack-sm">
            <div className="between">
              <h3>How is it sold?</h3>
              <Segmented options={[['in_stock', 'Ready in stock'], ['made_to_order', 'Made to order'], ['service', 'Service / booking'], ['salam', 'Order ahead'], ['wakala', 'We buy it for you'], ['request', 'On request']]} value={p.fulfilment} onChange={set('fulfilment')} />
            </div>
            <details className="how-pick small">
              <summary>Which one do I choose?</summary>
              <ul>
                <li><b>Ready in stock</b>: you have it now. The customer pays and gets it.</li>
                <li><b>Made to order</b>: you make it after the order, e.g. cakes, tailoring, furniture.</li>
                <li><b>Service / booking</b>: the customer books a time, e.g. hair, cleaning, repairs.</li>
                <li><b>Order ahead</b>: you don't have it yet but can surely get it, and you know exactly what it is and when it will arrive. The customer pays the full price now and you are paid straight away; you must have it ready for ZaMarket to collect in time for the date.</li>
                <li><b>We buy it for you</b>: the customer wants a particular item that you buy for them, e.g. a phone or part from a supplier. They pay the item cost plus your fee.</li>
                <li><b>On request</b>: you're not sure you can get it, or when. Nobody pays. People ask for it, and when you've bought it with your own money you tell them it's in.</li>
              </ul>
              <p className="tiny muted">Not sure? If you can't promise a date, use On request. Never take money for something you can't be sure to deliver.</p>
            </details>
            {aheadBlocked && ['salam', 'wakala'].includes(p.fulfilment) && p.fulfilment !== product.fulfilment && (
              <p className="warn-line warn">Order ahead and We buy it for you are for sellers ZaMarket has approved for them, because ZaMarket pays you as soon as the buyer pays and guarantees the buyer's refund. Choose <b>On request</b> for now, or WhatsApp ZaMarket on 096 189 0260 to ask.</p>
            )}
            {p.fulfilment === 'salam' ? (
              <div className="form-grid">
                <p className="small muted span">Order ahead (salam): for items you don't have yet but can surely get. The buyer pays the <b>full price</b> up front, you are paid straight away (minus ZaMarket's share), and you must have exactly what is described ready for ZaMarket by the date, even if your supplier fails. ZaMarket collects it, checks it matches, and delivers it. If it isn't ready, the buyer chooses to wait or gets a full refund, which you repay. Not for one particular item such as a used car.</p>
                <Field label="Exactly what the buyer gets" hint="Type, brand or model, size, colour, quantity, what is in the box. No room for doubt." span><Textarea rows={3} value={p.salam_spec || ''} onChange={set('salam_spec')} placeholder="e.g. Tecno Spark 20, 128 GB, 8 GB RAM, Gravity Black, new in sealed box with charger" /></Field>
                <Field label="Delivered within (days after payment)" hint="Give a safe number. The buyer sees a fixed date, e.g. Friday 26 December."><Input type="number" min="1" max="365" value={p.salam_days ?? ''} onChange={set('salam_days')} placeholder="14" /></Field>
                <label className="span row small"><input type="checkbox" checked={Boolean(p.salam_commit)} onChange={(e) => set('salam_commit')(e.target.checked)} /> I will deliver exactly this by the date, even if my supplier fails, or refund the buyer in full.</label>
              </div>
            ) : p.fulfilment === 'wakala' ? (
              <div className="form-grid">
                <p className="small muted span">We buy it for you (wakala): you buy the item for the customer, as their agent. The item money is theirs and is used only to buy it. Your earning is the fee. Keep the supplier's receipt, and if the item costs less, the difference goes back to the customer.</p>
                <Field label="Item cost from your supplier (K)" hint="The real price you will pay for one."><Input money value={p.wakala_cost} onChange={set('wakala_cost')} required /></Field>
                {sellerItem ? <>
                  <Field label="The fee you keep for buying it (K)" hint="Your earning for finding, buying and handing it over."><Input money value={p.wakala_take ?? ''} onChange={set('wakala_take')} required /></Field>
                  <div className="span"><WakalaMaths cost={p.wakala_cost} take={p.wakala_take} vendorId={vendorMode || p.vendor_id} /></div>
                </> : <>
                  <Field label="Service fee the customer pays (K)" hint={`ZaMarket keeps all of it. At least ${settings.wakala_min_fee_pct ?? 10}% of the item cost, and never under K${settings.wakala_min_fee ?? 20}.`}><Input money value={p.wakala_fee ?? ''} onChange={set('wakala_fee')} required /></Field>
                  <p className="small span">The customer pays <b>{money((Number(p.wakala_cost) || 0) + (Number(p.wakala_fee) || 0))}</b>, delivered free.</p>
                </>}
              </div>
            ) : p.fulfilment === 'request' ? (
              <div className="form-grid">
                <p className="small muted span">On request: buyers can't order or pay. They tap "Request this item" and leave their number. When enough people ask, buy it with your own money, then switch it to "Ready in stock" and tell them it's in (see Item requests).</p>
              </div>
            ) : SCHEDULED.includes(p.fulfilment) ? (
              <div className="form-grid">
                {p.fulfilment === 'service' && <>
                  <Field label="Where does it happen?"><Select value={p.service_location} onChange={set('service_location')} options={[['at_seller', "At the seller's place"], ['at_customer', "At the customer's place"], ['online', 'Online / by phone']]} /></Field>
                  <Field label="How long does it take? (optional)"><Input value={p.duration_text} onChange={set('duration_text')} placeholder="e.g. About 2 hours" /></Field>
                  <Field label="Times customers can book (optional)" hint="Separate with commas, e.g. 09:00, 11:00, 14:00. Leave empty for any time that day." span><Input value={p.time_slots_text} onChange={set('time_slots_text')} /></Field>
                  <Field label="Bookings per time"><Input type="number" min="1" value={p.slot_capacity} onChange={set('slot_capacity')} /></Field>
                </>}
                <Field label={p.fulfilment === 'service' ? 'Book how many days ahead?' : 'Order how many days ahead?'} hint="0 = the same day is fine"><Input type="number" min="0" value={p.lead_time_days} onChange={set('lead_time_days')} /></Field>
                <Field label={p.fulfilment === 'service' ? 'Most bookings per day (optional)' : 'Most you can make per day (optional)'}><Input type="number" min="1" value={p.daily_limit} onChange={set('daily_limit')} placeholder="No limit" /></Field>
                <Field label={p.fulfilment === 'service' ? 'Days you work' : 'Days you make it'} span>
                  <div className="chips wrap">
                    {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => {
                      const on = !p.order_days?.length || p.order_days.includes(i)
                      const toggle = () => {
                        const cur = p.order_days?.length ? p.order_days : [0, 1, 2, 3, 4, 5, 6]
                        const next = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i].sort()
                        set('order_days')(next.length === 7 ? [] : next)
                      }
                      return <button key={d} type="button" className={`chip ${on ? 'on' : ''}`} onClick={toggle}>{d}</button>
                    })}
                  </div>
                </Field>
                <Field label="Choices customers pick (one per line)" hint="e.g. Flavour: Vanilla, Chocolate, Red velvet" span><Textarea value={p.options_text} onChange={set('options_text')} rows={2} /></Field>
                <Field label="Question for the customer (optional)" hint={p.fulfilment === 'service' ? 'e.g. Anything we should know? Leave empty for none.' : 'e.g. Message on the cake. Leave empty for none.'} span><Input value={p.note_label} onChange={set('note_label')} /></Field>
              </div>
            ) : (
              <>
                <p className="small muted">Customers can order it while it's in stock.</p>
                <Field label="Choices customers pick (optional, one per line)" hint="e.g. Colour: Black, Blue"><Textarea value={p.options_text} onChange={set('options_text')} rows={2} /></Field>
              </>
            )}
          </div>
        </div>

        {vendorMode && (
          <div className="card flat">
            <VendorMath price={p.price} vendor={vendorProfile} onUsePrice={(v) => set('price')(String(v))} />
          </div>
        )}
        {!vendorMode && !isMarketer && (
          <div className="card flat">
            <div className="between mb"><h3>Economics</h3><Light tone={lt.tone} label={lt.label} /></div>
            <div className="grid-2 tight">
              <div>
                <Breakdown
                  items={[
                    ['Selling price', econ.price],
                    [`Product cost ${p.landed_units > 0 && p.cost_override == null ? '(from purchases)' : ''}`, -econ.productCost, 'bad'],
                    ['Packaging', -econ.packaging, 'bad'],
                    econ.commission ? ['Affiliate commission', -econ.commission, 'bad'] : null,
                    econ.marketplaceFee ? ['Marketplace fee', -econ.marketplaceFee, 'bad'] : null,
                    econ.paymentFee ? ['Payment fee', -econ.paymentFee, 'bad'] : null,
                  ]}
                  total={['Profit per unit', econ.netProfit, econ.netProfit > 0 ? 'ok' : 'bad']}
                />
                <p className="tiny muted mt">Margin {pct(econ.netMargin)} · Markup {pct(econ.markup)} · Break-even price {money(econ.breakEvenPrice)}</p>
                {p.landed_units > 0 && advanced && (
                  <p className="tiny muted">Landed cost total {money(p.landed_cost_total)} across {p.landed_units} sellable units → {money(cost)} each. Open Purchases for the full breakdown.</p>
                )}
              </div>
              <div className="stack-sm">
                <div className="between"><span className="small strong">Price for a target</span><Segmented options={[['markup', 'On cost'], ['margin', 'Of price']]} value={calc.mode} onChange={(m) => setCalc({ ...calc, mode: m })} /></div>
                <div className="row">
                  <Input type="number" value={calc.value} onChange={(v) => setCalc({ ...calc, value: v })} style={{ width: 90 }} /><span className="small">% {calc.mode} → <span className="strong">{money(suggested)}</span></span>
                  <button type="button" className="btn sm" onClick={() => set('price')(suggested)}>Use it</button>
                </div>
                <p className="tiny muted">Margin is profit ÷ price. Markup is profit ÷ cost. 50% markup on K10 is K15; 50% margin on K10 is K20.</p>
                <div className="form-grid">
                  <Field label="Cost override" hint="Leave empty to use landed cost"><Input money value={p.cost_override} onChange={set('cost_override')} /></Field>
                  <Field label="Packaging per unit"><Input money value={p.packaging_cost} onChange={set('packaging_cost')} placeholder={String(settings.default_packaging_cost ?? 0)} /></Field>
                  <Field label="Affiliate commission"><Select value={p.commission_type || ''} onChange={(v) => set('commission_type')(v || null)} options={[['', `Default (${settings.default_commission_pct}%)`], ['pct', 'Percentage'], ['flat', 'Flat amount']]} /></Field>
                  {p.commission_type && <Field label={p.commission_type === 'pct' ? 'Commission %' : 'Commission K'}><Input money value={p.commission_value} onChange={set('commission_value')} /></Field>}
                </div>
              </div>
            </div>
          </div>
        )}

        {!isNew && !vendorMode && p.owner_type === 'founder' && (
          <div className="card flat">
            <h3 className="mb">Stock</h3>
            <div className="grid-3">
              <div><div className="tiny muted">Available</div><div className="strong">{p.stock_available}</div></div>
              <div><div className="tiny muted">Reserved</div><div className="strong">{p.stock_reserved}</div></div>
              <div><div className="tiny muted">Sold</div><div className="strong">{p.stock_sold}</div></div>
              <div><div className="tiny muted">Returned</div><div className="strong">{p.stock_returned}</div></div>
              <div><div className="tiny muted">Damaged</div><div className="strong">{p.stock_damaged}</div></div>
              <div><div className="tiny muted">Lost</div><div className="strong">{p.stock_lost}</div></div>
            </div>
            <p className="tiny muted mt">Stock comes in through Purchases. Use Inventory for adjustments.</p>
          </div>
        )}


        <div className="btn-row">
          <button className="btn primary">{isNew ? 'Create' : 'Save changes'}</button>
          {!isNew && !vendorMode && <a className="btn" href={`/admin/products/${p.id}/page`}>Design the page</a>}
          {vendorMode && p.status !== 'published' && <button type="button" className="btn" onClick={() => save('submitted')}>Save and send for review</button>}
          {!vendorMode && !isMarketer && p.status !== 'published' && (p.status !== 'submitted' || p.owner_type === 'founder') && <button type="button" className="btn copper" onClick={() => save('published')}>Save and publish</button>}
          {isMarketer && ['draft', 'rejected'].includes(p.status || 'draft') && <button type="button" className="btn copper" onClick={() => save('submitted')}>Send to the founder to go live</button>}
          {isMarketer && p.status === 'published' && <button type="button" className="btn" onClick={() => save('out_of_stock')}>Mark sold out</button>}
          {isMarketer && p.status === 'out_of_stock' && <button type="button" className="btn" onClick={() => save('published')}>Back in stock</button>}
          {!isNew && !isMarketer && <button type="button" className="btn danger" onClick={remove} disabled={removing}>
            {removing ? 'Removing…' : 'Delete'}
          </button>}
        </div>
      </form>
    </Modal>
  )
}


export function StudioPage() {
  const { settings } = useAuth()
  return (
    <div className="stack">
      <div className="page-head">
        <div><h1>Creative Studio</h1><p>Price lists and promotions built from the live catalogue, so the prices are never out of date.</p></div>
      </div>
      <CreativeStudio vendor={{ business_name: settings.business_name || 'ZaMarket' }} />
    </div>
  )
}
