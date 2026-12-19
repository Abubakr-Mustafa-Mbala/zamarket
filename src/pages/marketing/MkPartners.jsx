import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { useOpenParam, focusCard } from '../../lib/useOpenParam'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { money, date } from '../../lib/format'
import { prettyPhone, waNumber } from '../../lib/phone'
import { Loading, useToast } from '../../components/ui'

// Affiliates and sellers: approve new ones, and see what each affiliate sells.
// Commission rates, fees, payouts and bank details stay with the founder.
const SITE = 'https://zamarket.shop'
export function inviteMessage(inv) {
  const first = (inv.name || '').trim().split(/\s+/)[0] || ''
  const seller = inv.kind === 'vendor'
  return `Hi${first ? ' ' + first : ''}, this is ZaMarket. Good news: your ${seller ? 'seller' : 'affiliate'} application is approved.\n\nTap this link to make your login and open your ${seller ? 'shop' : 'dashboard'}. You do not need to apply again:\n${SITE}/join/${inv.code}\n\nThe link is only for you.`
}

const WORD = { pending: 'Waiting', approved: 'Active', rejected: 'Declined', suspended: 'On hold', terminated: 'Ended' }

export default function MkPartners() {
  const toast = useToast()
  const { search } = useLocation()
  const [tab, setTab] = useState(() => (new URLSearchParams(search).get('tab') === 'sellers' ? 'sellers' : 'affiliates'))
  const [days, setDays] = useState(30)
  const [busy, setBusy] = useState('')
  const { data, error, loading, reload } = useData(async () => {
    const { data: d, error: e } = await supabase.rpc('mk_partners', { p_days: days })
    if (e) throw new Error(/does not exist|schema cache/i.test(e.message) ? 'Run SQL 55 in Supabase to switch this on.' : e.message)
    return d
  }, [days])
  // Applications sent on the website without an account. They are saved as
  // leads, so they are shown here too: an application is never only in Leads.
  const { data: web, reload: reloadWeb } = useData(async () => {
    const { data: d } = await supabase.from('leads').select('id,name,phone,area,interest,stage,source,created_at')
      .in('source', ['affiliate_application', 'vendor_application']).in('stage', ['new', 'contacted', 'engaged']).order('created_at', { ascending: false }).limit(50)
    return d || []
  }, [])
  const { data: invites, reload: reloadInvites } = useData(async () => {
    const { data: d } = await supabase.rpc('open_partner_invites')
    return Array.isArray(d) ? d : []
  }, [])
  const approveWeb = async (l) => {
    setBusy(l.id)
    const { error: e } = await supabase.rpc('approve_web_application', { p_lead: l.id })
    setBusy('')
    if (e) return toast(/does not exist|schema cache/i.test(e.message) ? 'Run SQL 89 in Supabase to switch this on.' : e.message, true)
    toast('Approved. Now send them their login link on WhatsApp.')
    reloadWeb(); reloadInvites(); reload()
  }
  const notNow = async (l) => {
    if (!window.confirm(`Turn down ${l.name}? You can still find them in Leads.`)) return
    const { error: e } = await supabase.from('leads').update({ stage: 'lost', last_contact_at: new Date().toISOString() }).eq('id', l.id)
    if (e) return toast(e.message, true)
    toast('Turned down.'); reloadWeb()
  }
  const contacted = async (id) => {
    const { error: e } = await supabase.from('leads').update({ stage: 'contacted', last_contact_at: new Date().toISOString() }).eq('id', id)
    if (e) return toast(e.message, true)
    toast('Marked as contacted'); reloadWeb()
  }
  // a notification's link: show that application
  useOpenParam(!!data && !!web, (id) => {
    const isSeller = (data?.sellers || []).some((v) => v.id === id) || (web || []).some((l) => l.id === id && l.source === 'vendor_application')
    setTab(isSeller ? 'sellers' : 'affiliates')
    focusCard(`p-${id}`)
  })
  if (loading && !data) return <Loading />
  if (error) return <div className="card" role="alert"><strong>This could not be loaded.</strong><p className="small muted">{error}</p><button type="button" className="btn small" onClick={reload}>Try again</button></div>

  const review = async (table, id, status) => {
    let reason = null
    if (status === 'rejected') { reason = window.prompt('Why not? (kept on file, not sent automatically)'); if (reason === null) return }
    setBusy(id)
    const { error: e } = await supabase.rpc('review_application', { p_table: table, p_id: id, p_status: status, p_reason: reason || null })
    setBusy('')
    if (e) return toast(e.message, true)
    toast(status === 'approved' ? (table === 'resellers' ? 'Approved. They can now sign in and share products.' : 'Approved. They can now sign in and list products.') : 'Declined.')
    reload()
  }
  const aff = data.affiliates || []
  const sel = data.sellers || []
  const affWaiting = aff.filter((a) => a.status === 'pending')
  const selWaiting = sel.filter((v) => v.status === 'pending')
  const affWeb = (web || []).filter((l) => l.source === 'affiliate_application')
  const selWeb = (web || []).filter((l) => l.source === 'vendor_application')
  const active = aff.filter((a) => a.status === 'approved')
  const selling = active.filter((a) => a.orders > 0)

  const Contact = ({ phone, name }) => phone ? <span className="fm-actions">
    <a className="btn small primary" href={`https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(`Hi ${name || ''}, this is ZaMarket.`.replace('Hi ,', 'Hi,'))}`} target="_blank" rel="noreferrer">WhatsApp</a>
    <a className="btn small" href={`tel:${phone}`}>{prettyPhone(phone)}</a>
  </span> : null

  const WebApps = ({ list, seller }) => list.length > 0 && <div className="card stack">
    <b>Applied on the website · no account yet</b>
    <p className="tiny muted" style={{ margin: 0 }}>Call or WhatsApp them first. When you are happy, tap Approve: their {seller ? 'shop' : 'affiliate account'} is made, and you send them one link to make their login. They do not apply again.</p>
    <ul className="inq-list">{list.map((l) => (
      <li key={l.id} id={`p-${l.id}`} className={l.stage === 'new' ? 'new' : ''}>
        <div><b>{l.name}</b><div className="small">{[l.area, l.stage !== 'new' && 'contacted'].filter(Boolean).join(' · ')}</div>{l.interest && <div className="tiny muted">{l.interest}</div>}<div className="tiny muted">Applied {date(l.created_at)}</div></div>
        <span className="fm-actions">
          <button type="button" className="btn small primary" disabled={busy === l.id} onClick={() => approveWeb(l)}>{busy === l.id ? 'Approving…' : 'Approve'}</button>
          {l.stage === 'new' && <button type="button" className="btn small ghost" onClick={() => contacted(l.id)}>Mark contacted</button>}
          <button type="button" className="btn small ghost" onClick={() => notNow(l)}>Not now</button>
          <Contact phone={l.phone} name={l.name} />
        </span>
      </li>))}</ul>
  </div>
  const Invites = ({ kind }) => {
    const list = (invites || []).filter((i) => i.kind === kind)
    if (!list.length) return null
    return <div className="card stack">
      <b>Approved · waiting for them to make their login</b>
      <p className="tiny muted" style={{ margin: 0 }}>Send each one their link. It stays here until they open it and make their login.</p>
      <ul className="inq-list">{list.map((i) => (
        <li key={i.code}>
          <div><b>{i.name}</b><div className="tiny muted">Approved {date(i.created_at)}{i.expired ? ' · link expired' : ''}</div><div className="tiny muted">zamarket.shop/join/{i.code}</div></div>
          <span className="fm-actions">
            {i.expired && i.lead_id && <button type="button" className="btn small" disabled={busy === i.lead_id} onClick={() => approveWeb({ id: i.lead_id })}>Renew link</button>}
            <a className="btn small primary" href={`https://wa.me/${waNumber(i.phone)}?text=${encodeURIComponent(inviteMessage(i))}`} target="_blank" rel="noreferrer">Send link on WhatsApp</a>
            <button type="button" className="btn small ghost" onClick={() => { navigator.clipboard?.writeText(`${SITE}/join/${i.code}`); toast('Link copied') }}>Copy link</button>
          </span>
        </li>))}</ul>
    </div>
  }

  return (
    <div className="stack disc">
      <div className="wanted-stats">
        <div><b>{affWaiting.length + selWaiting.length + affWeb.length + selWeb.length}</b><span>applications waiting</span></div>
        <div><b>{active.length}</b><span>active affiliates</span></div>
        <div><b>{selling.length}</b><span>affiliates who sold in {days} days</span></div>
      </div>
      <div className="sr-kinds" role="tablist">
        {[['affiliates', `Affiliates${affWaiting.length + affWeb.length ? ` (${affWaiting.length + affWeb.length} waiting)` : ''}`], ['sellers', `Sellers${selWaiting.length + selWeb.length ? ` (${selWaiting.length + selWeb.length} waiting)` : ''}`]].map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'affiliates' && <>
        <WebApps list={affWeb} />
        <Invites kind="reseller" />
        {affWaiting.length > 0 && <div className="card stack">
          <b>Waiting for approval</b>
          <ul className="inq-list">{affWaiting.map((a) => (
            <li key={a.id} id={`p-${a.id}`} className="new">
              <div><b>{a.name}</b><div className="small">{[a.location, a.source && `found us via ${a.source}`].filter(Boolean).join(' · ')}</div>{a.experience && <div className="tiny muted">{a.experience}</div>}<div className="tiny muted">Applied {date(a.joined)}</div></div>
              <span className="fm-actions">
                <button type="button" className="btn small primary" disabled={busy === a.id} onClick={() => review('resellers', a.id, 'approved')}>Approve</button>
                <button type="button" className="btn small ghost" disabled={busy === a.id} onClick={() => review('resellers', a.id, 'rejected')}>Decline</button>
                <Contact phone={a.phone} name={a.name} />
              </span>
            </li>))}</ul>
        </div>}
        <div className="card stack">
          <div className="wanted-top"><b>How each affiliate is doing</b>
            <select className="input" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Period" style={{ width: 'auto' }}>{[7, 30, 90].map((d) => <option key={d} value={d}>Last {d} days</option>)}</select></div>
          <div className="disc-scroll"><table className="table"><thead><tr><th>Affiliate</th><th>Link visits</th><th>Orders</th><th>Sales</th><th>Last sale</th><th>Target</th><th></th></tr></thead><tbody>
            {active.length === 0 && <tr><td colSpan={7} className="muted">No active affiliates yet.</td></tr>}
            {active.map((a) => (
              <tr key={a.id} id={`p-${a.id}`}>
                <td><b>{a.name}</b><div className="tiny muted">{a.code ? `zamarket.shop/r/${a.code}` : ''}{a.location ? ` · ${a.location}` : ''}</div></td>
                <td>{a.clicks}</td><td>{a.orders}</td><td>{money(a.sales, { whole: true })}</td>
                <td className="small">{a.last_sale ? date(a.last_sale) : <span className="warn-text">No sale yet</span>}</td>
                <td className="small">{a.target ? `${a.target}/month` : '—'}</td>
                <td><Contact phone={a.phone} name={a.name} /></td>
              </tr>))}
          </tbody></table></div>
          <p className="tiny muted">Message the ones with no sale yet: most need one product to start with and a video to share (Video maker). Commission rates are set by the founder.</p>
        </div>
        <p className="small"><Link to="/admin/affiliate-recruiting">Recruit more affiliates →</Link></p>
      </>}

      {tab === 'sellers' && <>
        <WebApps list={selWeb} seller />
        <Invites kind="vendor" />
        {selWaiting.length > 0 && <div className="card stack">
          <b>Waiting for approval</b>
          <ul className="inq-list">{selWaiting.map((v) => (
            <li key={v.id} id={`p-${v.id}`} className="new">
              <div><b>{v.name}</b>{v.owner && <span className="small"> · {v.owner}</span>}<div className="small">{[v.category, v.location].filter(Boolean).join(' · ')}</div>{v.description && <div className="tiny muted">{v.description}</div>}<div className="tiny muted">Applied {date(v.joined)}</div></div>
              <span className="fm-actions">
                <button type="button" className="btn small primary" disabled={busy === v.id} onClick={() => review('vendors', v.id, 'approved')}>Approve</button>
                <button type="button" className="btn small ghost" disabled={busy === v.id} onClick={() => review('vendors', v.id, 'rejected')}>Decline</button>
                <Contact phone={v.phone} name={v.owner || v.name} />
              </span>
            </li>))}</ul>
          <p className="tiny muted">Before approving: speak to them, check what they sell is real and lawful. The founder sets their fees.</p>
        </div>}
        <div className="card stack">
          <b>Sellers</b>
          <div className="disc-scroll"><table className="table"><thead><tr><th>Seller</th><th>Status</th><th>Activation</th><th>Live products</th><th>Waiting for review</th><th>Paid orders ({days} days)</th><th></th></tr></thead><tbody>
            {sel.filter((v) => v.status !== 'pending').map((v) => (
              <tr key={v.id} id={`p-${v.id}`}><td><b>{v.name}</b><div className="tiny muted">{[v.category, v.location].filter(Boolean).join(' · ')}</div></td><td className="small">{WORD[v.status] || v.status}</td><td className="small">{v.status !== 'approved' ? '—' : v.first_paid_order ? 'First paid order ' + date(v.first_paid_order) : v.live_products ? 'Live · awaiting first payment' : 'Needs a live listing'}</td><td>{v.live_products}</td><td>{v.products_waiting}</td><td>{v.orders}</td><td><Contact phone={v.phone} name={v.owner || v.name} /></td></tr>))}
          </tbody></table></div>
        </div>
      </>}
    </div>
  )
}
