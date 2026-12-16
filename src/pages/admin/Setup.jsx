import { useState } from 'react'
import { supabase, q } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { DEFAULT_DEPARTMENTS, ICON_KEYS, iconByKey } from '../../lib/categories'
import { money, pct, date, datetime, n, title } from '../../lib/format'
import { Badge, Table, Loading, Field, Input, Select, Textarea, Segmented, useToast, Stat, Tabs, CopyLine } from '../../components/ui'
import TwoStep from '../../components/TwoStep'
import SmallPhotos from '../../components/SmallPhotos'

// ---------------- Reports ----------------
export function Reports() {
  const [tab, setTab] = useState('products')
  const { data, loading } = useData(async () => {
    const [items, orders] = await Promise.all([
      q(supabase.from('order_items').select('quantity,line_total,unit_cost_snapshot,product:products(name,owner_type),orders!inner(status,channel,source,seller_type,created_at,delivery_fee)').eq('orders.status', 'completed')),
      q(supabase.from('orders').select('status,channel,source,seller_type,total,created_at,is_local')),
    ])
    const prod = {}
    for (const it of items) {
      const k = it.product?.name || '?'
      prod[k] = prod[k] || { id: k, name: k, owner: it.product?.owner_type, units: 0, revenue: 0, cost: 0 }
      prod[k].units += it.quantity; prod[k].revenue += n(it.line_total); prod[k].cost += it.product?.owner_type === 'founder' ? n(it.unit_cost_snapshot) * it.quantity : 0
    }
    const chan = {}
    for (const o of orders.filter((o) => !['cancelled', 'fraud_review'].includes(o.status))) {
      const k = o.channel; chan[k] = chan[k] || { id: k, name: title(k), orders: 0, revenue: 0 }; chan[k].orders += 1; chan[k].revenue += n(o.total)
    }
    const st = {}
    for (const o of orders) { st[o.status] = (st[o.status] || 0) + 1 }
    const total = orders.length || 1
    return {
      products: Object.values(prod).map((p) => ({ ...p, profit: p.revenue - p.cost, margin: p.revenue ? ((p.revenue - p.cost) / p.revenue) * 100 : 0 })).sort((a, b) => b.profit - a.profit),
      channels: Object.values(chan).sort((a, b) => b.revenue - a.revenue),
      health: Object.entries(st).map(([k, v]) => ({ id: k, status: k, count: v, share: (v / total) * 100 })).sort((a, b) => b.count - a.count),
      local: orders.filter((o) => o.is_local).length, outside: orders.filter((o) => !o.is_local).length,
      sellers: ['founder', 'reseller', 'vendor'].map((s) => ({ id: s, name: title(s), orders: orders.filter((o) => o.seller_type === s && !['cancelled', 'fraud_review'].includes(o.status)).length })),
    }
  }, [])
  if (loading || !data) return <Loading />
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Reports</h1><p>Completed orders only, unless stated. What sells, where it sells, and what goes wrong.</p></div></div>
      <Tabs tabs={[['products', 'Products'], ['channels', 'Channels & sellers'], ['health', 'Order health']]} value={tab} onChange={setTab} />
      {tab === 'products' && (
        <Table rows={data.products} empty="No completed orders yet" cols={[
          { key: 'name', label: 'Product', render: (p) => <div><div className="strong">{p.name}</div><div className="tiny muted">{p.owner === 'vendor' ? 'Vendor product' : 'Our product'}</div></div> },
          { key: 'units', label: 'Units', num: true },
          { key: 'revenue', label: 'Revenue', num: true, render: (p) => money(p.revenue) },
          { key: 'profit', label: 'Gross profit', num: true, render: (p) => p.owner === 'vendor' ? '—' : money(p.profit) },
          { key: 'margin', label: 'Margin', num: true, render: (p) => p.owner === 'vendor' ? '—' : pct(p.margin) },
        ]} />
      )}
      {tab === 'channels' && (
        <div className="grid-2 tight">
          <div className="card"><h3 className="mb">By channel</h3><Table rows={data.channels} cols={[{ key: 'name', label: 'Channel' }, { key: 'orders', label: 'Orders', num: true }, { key: 'revenue', label: 'Revenue', num: true, render: (c) => money(c.revenue) }]} /></div>
          <div className="card stack">
            <div><h3 className="mb">By seller</h3><Table rows={data.sellers} cols={[{ key: 'name', label: 'Seller' }, { key: 'orders', label: 'Orders', num: true }]} /></div>
            <div className="grid-2"><Stat label="Lusaka District" value={data.local} sub="orders" /><Stat label="Outside zone" value={data.outside} sub="orders" /></div>
          </div>
        </div>
      )}
      {tab === 'health' && (
        <Table rows={data.health} cols={[{ key: 'status', label: 'Status', render: (h) => <Badge status={h.status} /> }, { key: 'count', label: 'Orders', num: true }, { key: 'share', label: 'Share', num: true, render: (h) => pct(h.share) }]} />
      )}
    </div>
  )
}

// ---------------- Team ----------------
const ROLES = ['founder', 'ops', 'finance', 'delivery', 'marketing', 'vendor', 'reseller', 'customer']
// What people see: the 'reseller' role is called Affiliate everywhere.
const roleName = (r) => ({ reseller: 'Affiliate', ops: 'Operations', marketing: 'Marketing manager' })[r] || title(r)
export function Team() {
  const toast = useToast()
  const { user, settings, refresh, isFounder } = useAuth()
  const [search, setSearch] = useState('')
  const [invite, setInvite] = useState({ email: '', role: 'ops' })
  const { data, loading, reload } = useData(async () => ({
    people: await q(supabase.from('profiles').select('*').order('created_at', { ascending: false })),
    invites: isFounder ? await q(supabase.from('staff_invites').select('*').is('used_at', null).order('created_at', { ascending: false })) : [],
  }), [])
  const founders = settings.founder_emails || []
  const rows = (data?.people || []).filter((p) => !search || (p.full_name || '').toLowerCase().includes(search.toLowerCase()) || (p.email || '').includes(search))
  const staff = rows.filter((p) => p.role !== 'customer')

  // Changing someone's role is one tap on a dropdown, and dropping a colleague
  // to "customer" locks them out of everything. It is easy to do by accident
  // while looking around, so taking access away now asks first; granting it
  // does not, because a wrong grant is noticed and undone, while a wrong
  // removal is usually noticed by the person who can no longer work.
  const RANK = { customer: 0, reseller: 1, vendor: 1, staff: 2, marketing: 2, admin: 3, founder: 4 }
  const setRole = async (p, role) => {
    const losing = (RANK[role] ?? 0) < (RANK[p.role] ?? 0)
    const who = p.full_name || p.email
    if (p.id === user.id && role !== 'founder'
      && !window.confirm('Remove your own founder role? You will lose access to founder-only pages.')) return
    if (p.id !== user.id && losing && !window.confirm(
      `Move ${who} from ${roleName(p.role)} to ${roleName(role)}?\n\n`
      + `They will lose access to everything a ${roleName(p.role).toLowerCase()} can see and do. `
      + 'You can set it back afterwards, but they will be locked out until you do.')) {
      reload()
      return
    }
    const { error } = await supabase.from('profiles').update({ role }).eq('id', p.id)
    if (error) return toast(error.message, true)
    toast(`${who} is now ${roleName(role)}`); reload()
  }
  const sendInvite = async (e) => {
    e.preventDefault()
    const email = invite.email.trim().toLowerCase()
    if (!email.includes('@')) return toast('Enter their email address', true)
    if (invite.role === 'founder' && !founders.includes(email)) return toast('Add them to the founders list below first', true)
    const { error } = await supabase.from('staff_invites').upsert({ email, role: invite.role, invited_by: user.id, used_at: null })
    if (error) return toast(error.message, true)
    toast('Invite ready'); setInvite({ email: '', role: 'ops' }); reload()
  }
  const cancelInvite = async (email) => {
    const { error } = await supabase.from('staff_invites').delete().eq('email', email)
    if (error) return toast(error.message, true)
    reload()
  }
  const saveFounders = async (list) => {
    const { error } = await supabase.from('settings').update({ value: list }).eq('key', 'founder_emails')
    if (error) return toast(error.message, true)
    await refresh(); toast('Founders list updated')
  }

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Team</h1>
          <p>Only people you invite get access. Everyone else who signs up is a customer.</p>
        </div>
        <Input value={search} onChange={setSearch} placeholder="Search" style={{ maxWidth: 220 }} />
      </div>

      {isFounder && (
        <div className="grid-2 tight">
          <section className="card stack-sm">
            <h3>Invite someone</h3>
            <p className="small muted">Send them the sign-up link. When they create an account with this email, they get this role automatically.</p>
            <form onSubmit={sendInvite} className="row">
              <Input type="email" value={invite.email} onChange={(v) => setInvite({ ...invite, email: v })} placeholder="their@email.com" style={{ flex: 1, minWidth: 160 }} />
              <Select value={invite.role} onChange={(v) => setInvite({ ...invite, role: v })} options={ROLES.filter((r) => r !== 'customer').map((r) => [r, roleName(r)])} />
              <button className="btn primary">Add invite</button>
            </form>
            {(data?.invites || []).length > 0 && (
              <div className="mini-table">
                {data.invites.map((i) => (
                  <div key={i.email} className="mini-row">
                    <span className="grow"><strong>{i.email}</strong><span className="tiny muted">Will join as {roleName(i.role)}</span></span>
                    <CopyLine text={`${window.location.origin}/login`} />
                    <button className="btn sm ghost" onClick={() => cancelInvite(i.email)}>Cancel</button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card stack-sm">
            <h3>Founders</h3>
            <p className="small muted">Only these email addresses can hold the founder role. This is what stops anyone else signing up as a founder.</p>
            <div className="chips wrap">
              {founders.map((f) => (
                <span key={f} className="chip on">{f}
                  {founders.length > 1 && <button type="button" aria-label={`Remove ${f}`} className="chip-x" onClick={() => { if (window.confirm(`Remove ${f} from the founders list?`)) saveFounders(founders.filter((x) => x !== f)) }}>✕</button>}
                </span>
              ))}
            </div>
            <form className="row" onSubmit={(e) => { e.preventDefault(); const v = e.target.email.value.trim().toLowerCase(); if (v.includes('@')) { saveFounders([...founders, v]); e.target.reset() } }}>
              <input className="input" name="email" type="email" placeholder="partner@email.com" style={{ flex: 1, minWidth: 160 }} />
              <button className="btn">Add founder email</button>
            </form>
          </section>
        </div>
      )}

      <section className="card">
        <h3 className="mb">Your team</h3>
        {loading ? <Loading /> : (
          <Table rows={staff} empty="No staff yet" cols={[
            { key: 'full_name', label: 'Person', render: (p) => <div><div className="strong">{p.full_name || '—'}</div><div className="tiny muted">{p.email}{p.phone ? ` · ${p.phone}` : ''}</div></div> },
            { key: 'created_at', label: 'Joined', render: (p) => date(p.created_at) },
            { key: 'role', label: 'Role', render: (p) => isFounder
              ? <select className="status-select" value={p.role} onChange={(e) => setRole(p, e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}</select>
              : <Badge>{roleName(p.role)}</Badge> },
          ]} />
        )}
        <p className="tiny muted mt">Founder: everything. Ops: orders, products, stock. Finance: money. Delivery: deliveries. Marketing: campaigns, leads and content, no finance. Vendor and affiliate roles come from approved applications.</p>
      </section>

      {search && rows.length !== staff.length && (
        <section className="card">
          <h3 className="mb">Customers matching “{search}”</h3>
          <Table rows={rows.filter((p) => p.role === 'customer')} empty="None" cols={[
            { key: 'full_name', label: 'Person', render: (p) => <div><div className="strong">{p.full_name || '—'}</div><div className="tiny muted">{p.email}</div></div> },
            { key: 'role', label: 'Make staff', render: (p) => isFounder ? <select className="status-select" value={p.role} onChange={(e) => setRole(p, e.target.value)}>{ROLES.map((r) => <option key={r} value={r}>{roleName(r)}</option>)}</select> : '—' },
          ]} />
        </section>
      )}
    </div>
  )
}

// ---------------- Settings ----------------
const GROUPS = [
  {
    title: 'Order alerts and emails',
    fields: [
      { key: 'alert_email', label: 'Email to tell when an order arrives', type: 'text', help: 'A message lands here the moment an order is placed, with every tab closed. Leave empty for none.' },
      { key: 'alert_whatsapp', label: 'WhatsApp number for order alerts', type: 'text', help: 'Full international form, e.g. 260970000000. Needs a Meta WhatsApp Business account and an approved template, and Meta charges for each message \u2014 phone alerts and email are free, so set those up first.' },
      { key: 'alert_min_total', label: 'Only alert for orders of at least (K)', type: 'number', help: '0 alerts for every order. Raise it later if small orders become noise.' },
    ],
  },
  {
    title: 'Home page',
    note: 'The top of the home page and the sign-in page show three product photos from ZaMarket.',
    fields: [
      { key: 'home_photos', label: 'Products shown at the top', type: 'text', help: 'Paste up to 3 product links, separated by commas, e.g. zamarket.shop/p/2016-land-rover-discovery, zamarket.shop/p/…. Pick your best, brightest photos. Leave empty and the site picks cars and products from different sellers by itself.' },
    ],
  },
  {
    title: 'Your business',
    note: 'Used on receipts and messages to customers.',
    fields: [
      { key: 'business_name', label: 'Business name', type: 'text', help: 'Printed at the top of every receipt.' },
      { key: 'business_phone', label: 'Business phone', type: 'text', help: 'So customers can reach you from the receipt.' },
      { key: 'receipt_footer', label: 'Thank-you line on receipts', type: 'text', help: 'e.g. Thank you for shopping with us!' },
      { key: 'company_phone', label: 'Support number customers can call', type: 'text', help: 'Shown on the homepage and in the footer, for anyone whose order did not go as planned. Use a work number, not your personal one.' },
      { key: 'company_whatsapp', label: 'WhatsApp number', type: 'text', help: 'Shown next to the support number. The one most people will actually use.' },
      { key: 'company_email', label: 'Email', type: 'text' },
      { key: 'company_address', label: 'Where you can be found', type: 'text', help: 'An area is enough at first, e.g. "Kabwata, Lusaka". A real place builds trust.' },
      { key: 'company_registration', label: 'PACRA registration', type: 'text', help: 'Put "Registration in progress" until it comes through. Never claim what is not true.' },
      { key: 'social_facebook', label: 'Facebook page', type: 'text' },
      { key: 'social_instagram', label: 'Instagram', type: 'text', help: 'A username or a full link. Shown as a way to reach you for questions.' },
      { key: 'social_tiktok', label: 'TikTok', type: 'text' },
    ],
  },
  {
    title: 'Pricing',
    note: 'These only suggest prices. You can always type your own.',
    fields: [
      { key: 'target_markup_pct', label: 'Profit you want on top of cost (%)', type: 'number', help: 'If something costs you K100 and this is 50, the suggested price is K150.' },
      { key: 'default_packaging_cost', label: 'Packaging cost per item (K)', type: 'number', help: 'What a bag or box costs you, so profit is honest.' },
      { key: 'min_profit_per_unit', label: 'Least profit you will accept per item (K)', type: 'number', help: 'Below this, the system warns you.' },
      { key: 'target_margin_pct', label: 'Healthy profit share of the price (%)', type: 'number', help: 'Used for the green, yellow and red lights. 30 means about a third of the price is profit.' },
      { key: 'price_floor_margin_pct', label: 'Lowest profit share allowed on an offer (%)', type: 'number', help: 'Stops anyone publishing an offer that barely makes money. A founder can still approve it with a reason.' },
      { key: 'payment_fee_pct', label: 'Payment charge (%)', type: 'number', help: 'What a payment service like Airtel or MTN will take later. Leave at 0 while customers pay you directly.' },
    ],
  },
  {
    title: 'Delivery',
    note: 'Every seller product puts a small amount into the delivery fund, on top of what the seller asked. Bigger items put in more, up to the ceiling, and pay for the trips of small ones. Delivery → Delivery fund shows whether it is covering your trips.',
    fields: [
      { key: 'delivery_fund_pct', label: 'Delivery fund on each seller sale (%)', type: 'number', help: 'Of what the seller asked. 3 means a K500 item puts K15 aside for delivery. 0 switches the fund off. Changing it reprices seller products the next time each is saved.' },
      { key: 'delivery_fund_min', label: 'At least this much per item (K)', type: 'number', help: 'So a cheap item still pays something towards its trip.' },
      { key: 'delivery_fund_max', label: 'No more than this per item (K)', type: 'number', help: 'Keeps expensive items competitive. A K5,000 TV should not pay K150 for a K60 trip. 0 means no ceiling.' },
      { key: 'delivery_fund_takes_unclaimed', label: 'Unused affiliate share goes to the fund', type: 'switch', words: [['no', 'No, ZaMarket keeps it'], ['yes', 'Yes, into the fund']], help: 'When no affiliate brought the sale, the room kept for their commission goes to delivery instead of profit.' },
      { key: 'delivery_included', label: 'Delivery is included in my prices', type: 'switch', words: [['no', 'No, charge delivery'], ['yes', 'Yes, it is included']], help: 'On: customers are never charged delivery and the shop says Free delivery. Off: Lusaka District pays the fee below.' },
      { key: 'assumed_delivery_cost', label: 'What a delivery really costs you (K)', type: 'number', help: 'Used for profit when nobody records the actual cost. Free delivery for the customer is never free for you — this keeps profit honest.' },
      { key: 'monthly_fixed_costs', label: 'What the month must cover (K)', type: 'number', help: 'Rent, airtime, transport, data, subscriptions. Finance → Profit guard shows whether you have covered it.' },
      { key: 'local_delivery_fee', label: 'What a delivery actually costs you (K)', type: 'number', help: 'Your real cost for one trip inside Lusaka District. The customer is charged this plus the margin below.' },
      { key: 'delivery_margin_pct', label: 'Margin on delivery (%)', type: 'number', help: 'Added on top of the cost above, so delivery is not run at a loss. One fee per order however many items are in it; a customer who collects pays nothing.' },
    ],
  },
  {
    title: 'Vendors and affiliates',
    note: 'The vendor pays the marketplace fee, and the affiliate\'s commission comes out of that fee.',
    fields: [
      { key: 'pricing_mode', label: 'How vendors set prices', type: 'choice', options: [['vendor_take_home', 'They say what they want to receive'], ['shelf', 'They set the shopper\'s price']], help: 'Leave this on the first option. The vendor types what they want in their pocket and ZaMarket adds its share on top, so no vendor can price you into a loss. The second option is the old way, where your fee comes out of whatever they chose.' },
      { key: 'marketplace_fee_pct', label: 'Marketplace fee on a vendor sale (%)', type: 'number', help: 'Your share of every vendor sale. With the setting above, this is added on top of what the vendor asked for.' },
      { key: 'commission_allowance_pct', label: 'Room for affiliate commission in every price (%)', type: 'number', help: 'Built into every vendor price whether or not an affiliate is involved. If one referred the sale they are paid from this; if your own marketing brought the customer, you keep it. Set it to the highest commission you would ever pay, because it is also the cap.' },
      { key: 'price_rounding', label: 'Round shelf prices up to the nearest (K)', type: 'number', help: '1 gives whole kwacha. 5 gives prices like K115 and K120. Always rounded up, never down.' },
      { key: 'min_margin_kwacha', label: 'Warn if you would earn less than (K)', type: 'number', help: 'A vendor pricing something very cheap still costs you a phone call and a delivery. This warns them.' },
      { key: 'show_vendor_views', label: 'Let vendors see visitor numbers', type: 'switch', words: [['no', 'Keep them hidden'], ['yes', 'Show vendors the numbers']], help: 'Off while traffic is still small — a low number is discouraging. Turn it on once the shop is busy.' },
      { key: 'auto_publish_vendor_products', label: 'Publish seller products automatically', type: 'choice', options: [['false', 'No — I approve each one'], ['true', 'Yes — send them straight to the shop']], help: 'With this off, a product a seller sends waits for you to approve it, and no customer can order it until you do. That is safe at the start and a bottleneck once you have more than one or two sellers. Turn it on when you trust a seller\'s work; anything that goes live is still yours to unpublish.' },
      { key: 'verification_on', label: 'Seller verification', type: 'choice', options: [['off', 'Off'], ['on', 'On']], help: 'Keep this off until ZaMarket is registered and you are really checking sellers. While it is off, the site makes no claim about who a seller is, the price limit below does not apply, and nobody can be marked verified. Turning it on brings all of it back.' },
      { key: 'high_value_threshold', label: 'Verification needed above (K)', type: 'number', help: 'Only applies while seller verification is on. A brand-new vendor cannot publish an item above this price until someone from your team has met them and seen an ID or PACRA paper.' },
      { key: 'own_audience_fee_pct', label: 'Lower fee when the vendor brought the customer (%)', type: 'number', help: 'When someone buys through the vendor\'s own store link, you take this smaller fee instead.' },
      { key: 'default_commission_pct', label: 'Affiliate commission (%)', type: 'number', help: 'Paid on completed sales. A product can have its own rate instead. Below about 10% on cheap items, affiliates earn too little to bother.' },
      { key: 'affiliate_click_days', label: 'A click counts for (days)', type: 'number', help: 'Someone opens an affiliate link but buys later. Within this many days, the affiliate still gets the sale.' },
      { key: 'reseller_credit_days', label: 'Full commission on repeat orders for (days)', type: 'number', help: 'Their customer orders again with no link at all. Within this window the affiliate earns the full commission again.' },
      { key: 'first_sale_bonus', label: 'Bonus for the first sale of a product (K)', type: 'number', help: 'Paid to an affiliate the first time any product is ever sold through one, on top of their commission. It buys the first sale of a new listing. Watch it on cheap items — on a K150 product it can be most of what you earn. Set it to 0 to switch it off.' },
      { key: 'coverage_days', label: 'A product counts as neglected after (days)', type: 'number', help: 'Used by the Coverage report to show which products no affiliate has sold recently, so you can raise their commission or feature them instead of guessing.' },
      { key: 'affiliate_repeat_bonus', label: 'Thank-you after that window (K)', type: 'number', help: 'After the window above, the affiliate gets this flat amount each time that customer orders again.' },
      { key: 'vendor_referral_pct', label: 'Vendor referral share (%)', type: 'number', help: 'A vendor shares their ZaMarket link; if that shopper buys from any other seller, the vendor earns this share.' },
      { key: 'payout_minimum', label: 'Smallest payout (K)', type: 'number', help: 'Affiliates and vendors can ask to be paid once they have at least this much.' },
      { key: 'commission_grace_hours', label: 'Hours to wait before paying a commission', type: 'number', help: 'Time for the customer to report a problem. 24 is normal.' },
      { key: 'referral_reward', label: 'Reward when a customer brings a friend (K)', type: 'number', help: 'Paid after the friend\'s first order is completed.' },
      { key: 'training_url', label: 'Link to the academy where affiliates are trained', type: 'text', help: 'Training is not inside ZaMarket \u2014 it runs in your academy. Paste the https address affiliates should open, and it appears on their Training page. Leave it empty and no link is shown at all, rather than a dead page.' },
      { key: 'analytics_id', label: 'Google Analytics measurement ID', type: 'text', help: 'Looks like G-XXXXXXXXXX. Leave it empty and no Google script is loaded on the site at all \u2014 that is the default. It is for seeing how people move around; the money figures always come from your own order records, not from Google.' },
      { key: 'meta_pixel_id', label: 'Meta Pixel ID (Facebook and Instagram ads)', type: 'text', help: 'Numbers only, from Meta Events Manager \u2192 Data sources \u2192 your Pixel. Leave it empty and nothing from Facebook is loaded. Once set, Facebook learns which visitors look at products, tap WhatsApp, book lunch and order, so ads reach people likely to buy. No names, phone numbers or addresses are ever sent.' },
      { key: 'search_console_verified', label: 'Verified in Google Search Console', type: 'switch', words: [['no', 'Not yet'], ['yes', 'Verified']], help: 'Tick this once zamarket.shop is verified, so the Growth page stops asking.' },
    ],
  },
]

function ResetData() {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [word, setWord] = useState('')
  const [keep, setKeep] = useState(true)
  const [keepSellers, setKeepSellers] = useState(true)
  const [busy, setBusy] = useState(false)
  const run = async () => {
    setBusy(true)
    const { data, error } = await supabase.rpc('reset_test_data', {
      p_confirm: word, p_keep_products: keep, p_keep_sellers: keepSellers,
    })
    setBusy(false)
    if (error) return toast(error.message, true)
    const bits = [`${data.orders} orders`, `${data.customers} customers`]
    if (!keepSellers) bits.push(`${data.sellers} sellers`)
    if (!keep) bits.push(`${data.products} offerings`)
    toast(`Cleared ${bits.join(', ')}`)
    setOpen(false); setWord('')
  }
  return (
    <section className="card stack-sm" style={{ borderColor: 'var(--bad)' }}>
      <h3>Start fresh before you go live</h3>
      <p className="small muted">Deletes every test order, customer, lead, campaign, review, creative, stock count and money record, and sets order numbers back to 1001. Your team accounts and settings stay. This cannot be undone.</p>
      {!open ? <button className="btn danger" style={{ alignSelf: 'flex-start' }} onClick={() => setOpen(true)}>Clear test data</button> : (
        <div className="stack-sm">
          <label className="check"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep my products and suppliers (stock counts reset to zero)</label>
          <label className="check"><input type="checkbox" checked={keepSellers} onChange={(e) => setKeepSellers(e.target.checked)} /> Keep the sellers and affiliates already signed up</label>
          {!keepSellers && <p className="tiny" style={{ color: 'var(--bad)' }}>Every seller and affiliate record goes, along with their offerings. Their login accounts stay, so anyone real has to be signed up again.</p>}
          <Field label="Type DELETE to confirm"><Input value={word} onChange={setWord} placeholder="DELETE" /></Field>
          <div className="btn-row">
            <button className="btn danger" disabled={busy || word !== 'DELETE'} onClick={run}>{busy ? 'Clearing…' : 'Yes, clear everything'}</button>
            <button className="btn ghost" onClick={() => { setOpen(false); setWord('') }}>Cancel</button>
          </div>
        </div>
      )}
    </section>
  )
}

export function Settings() {
  const toast = useToast()
  const { settings, refresh, isFounder } = useAuth()
  const [f, setF] = useState({ ...settings })
  const [saving, setSaving] = useState(false)
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }))
  const capital = { inventory: 200, packaging: 50, delivery: 50, advertising: 100, reserve: 100, ...(f.capital_allocation || {}) }
  const setCapital = (k, v) => setF((x) => ({ ...x, capital_allocation: { ...capital, [k]: Number(v) || 0 } }))
  const depts = Array.isArray(f.departments) && f.departments.length ? f.departments : DEFAULT_DEPARTMENTS
  const setDepts = (list) => setF((x) => ({ ...x, departments: list }))

  const save = async () => {
    setSaving(true)
    try {
      const rows = []
      for (const g of GROUPS) for (const fld of g.fields) rows.push({ key: fld.key, value: fld.type === 'number' ? n(f[fld.key]) : fld.type === 'switch' ? (f[fld.key] === true || f[fld.key] === 'true') : (f[fld.key] ?? '') })
      rows.push({ key: 'capital_allocation', value: capital })
      rows.push({ key: 'departments', value: depts.filter((d) => d.name?.trim()) })
      rows.push({ key: 'reseller_terms', value: f.reseller_terms || '' })
      rows.push({ key: 'vendor_terms', value: f.vendor_terms || '' })
      for (const row of rows) {
        const { error } = await supabase.from('settings').upsert(row)
        if (error) throw new Error(`${row.key}: ${error.message}`)
      }
      await refresh()
      toast('Settings saved')
    } catch (e) { toast(e.message, true) } finally { setSaving(false) }
  }

  const totalCapital = Object.values(capital).reduce((t, v) => t + Number(v || 0), 0)

  return (
    <div className="stack" style={{ maxWidth: 820 }}>
      <div className="page-head">
        <div><h1>Settings</h1><p>Every rule the system follows. Each one explains what it does.</p></div>
        <button className="btn primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button>
      </div>

      <TwoStep />

      {GROUPS.map((g) => (
        <section key={g.title} className="card stack-sm">
          <h3>{g.title}</h3>
          {g.note && <p className="small muted">{g.note}</p>}
          <div className="settings-grid">
            {g.fields.map((fld) => (
              <Field key={fld.key} label={fld.label} hint={fld.help}>
                {fld.type === 'choice'
                  ? <Segmented options={fld.options} value={f[fld.key] ?? fld.options[0][0]} onChange={set(fld.key)} />
                  : fld.type === 'switch'
                  ? <Segmented options={fld.words || [['no', 'No'], ['yes', 'Yes']]} value={(f[fld.key] === true || f[fld.key] === 'true') ? 'yes' : 'no'} onChange={(v) => set(fld.key)(v === 'yes')} />
                  : <Input type={fld.type === 'number' ? 'number' : 'text'} value={f[fld.key] ?? ''} onChange={set(fld.key)} />}
              </Field>
            ))}
          </div>
        </section>
      ))}

      <section className="card stack-sm">
        <h3>Shop departments</h3>
        <p className="small muted">What customers see at the top of the shop and when choosing a category. Use only what you actually sell.</p>
        {depts.map((d, i) => (
          <div key={i} className="ob-row">
            <Input value={d.name} onChange={(v) => setDepts(depts.map((x, k) => (k === i ? { ...x, name: v } : x)))} placeholder="Department name" />
            <select className="input" style={{ maxWidth: 130 }} value={d.icon || 'other'} onChange={(e) => setDepts(depts.map((x, k) => (k === i ? { ...x, icon: e.target.value } : x)))} aria-label="Icon">
              {ICON_KEYS.map((k) => <option key={k} value={k}>{title(k)}</option>)}
            </select>
            <span className="ob-icon-preview">{iconByKey(d.icon)}</span>
            <button type="button" className="btn sm ghost" onClick={() => setDepts(depts.filter((_, k) => k !== i))} aria-label="Remove">✕</button>
            <button type="button" className="btn sm ghost" onClick={() => { if (i === 0) return; const c = [...depts]; [c[i - 1], c[i]] = [c[i], c[i - 1]]; setDepts(c) }} aria-label="Move up">↑</button>
          </div>
        ))}
        <button type="button" className="btn sm" onClick={() => setDepts([...depts, { name: '', icon: 'other' }])}>Add a department</button>
        <p className="tiny muted">Renaming a department doesn't change products already saved under the old name — edit those products to the new name.</p>
      </section>

      <section className="card stack-sm">
        <h3>Starting money plan</h3>
        <p className="small muted">How you plan to split your starting capital. It's a reminder, not a limit.</p>
        <div className="settings-grid">
          {[['inventory', 'Stock to sell'], ['packaging', 'Packaging'], ['delivery', 'Delivery and fuel'], ['advertising', 'Advertising'], ['reserve', 'Kept in reserve']].map(([k, label]) => (
            <Field key={k} label={label}><Input type="number" value={capital[k]} onChange={(v) => setCapital(k, v)} /></Field>
          ))}
        </div>
        <p className="small"><span className="muted">Total planned:</span> <strong>{totalCapital.toLocaleString()}</strong></p>
      </section>

      <section className="card stack-sm">
        <h3>The rules people agree to</h3>
        <p className="small muted">Shown on the application forms. Write them in your own words — keep them fair and true.</p>
        <Field label="Affiliate rules"><Textarea value={f.reseller_terms ?? ''} onChange={set('reseller_terms')} rows={5} /></Field>
        <Field label="Vendor rules"><Textarea value={f.vendor_terms ?? ''} onChange={set('vendor_terms')} rows={5} /></Field>
        <p className="tiny muted">Have someone check these against Zambian law before you rely on them in a dispute.</p>
      </section>

      <SmallPhotos />

      {isFounder && <ResetData />}

      <section className="card small">
        <p className="strong" style={{ color: 'var(--ink)' }}>How a vendor sale is split</p>
        <p className="mt">On a K500 vendor sale with a {f.marketplace_fee_pct ?? 10}% fee and a {f.default_commission_pct ?? 5}% affiliate commission:
          the vendor receives {money(500 - (500 * n(f.marketplace_fee_pct ?? 10)) / 100)}, you keep {money((500 * n(f.marketplace_fee_pct ?? 10)) / 100 - (500 * n(f.default_commission_pct ?? 5)) / 100)},
          and the affiliate earns {money((500 * n(f.default_commission_pct ?? 5)) / 100)} out of your fee. If no affiliate was involved, you keep the whole fee.</p>
      </section>

      <div className="btn-row"><button className="btn primary" onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save settings'}</button></div>
    </div>
  )
}

// ---------------- Audit ----------------
export function Audit() {
  const [search, setSearch] = useState('')
  const { data, loading } = useData(() => q(supabase.from('audit_logs').select('*,user:profiles(full_name,email)').order('created_at', { ascending: false }).limit(500)), [])
  const rows = (data || []).filter((l) => !search || l.action.includes(search) || l.entity.includes(search) || (l.reason || '').toLowerCase().includes(search.toLowerCase()))
  return (
    <div className="stack">
      <div className="page-head"><div><h1>Audit log</h1><p>Prices, fees, statuses, stock and money changes — who, what, when, why.</p></div><Input value={search} onChange={setSearch} placeholder="Filter" style={{ maxWidth: 220 }} /></div>
      {loading ? <Loading /> : (
        <Table rows={rows} empty="Nothing logged yet" cols={[
          { key: 'created_at', label: 'When', render: (l) => <span className="tiny">{datetime(l.created_at)}</span> },
          { key: 'user', label: 'Who', render: (l) => l.user?.full_name || l.user?.email || 'Customer / system' },
          { key: 'action', label: 'What', render: (l) => <span className="strong">{title(l.action)}</span> },
          { key: 'change', label: 'Change', render: (l) => <span className="tiny">{l.old_value ? `${JSON.stringify(l.old_value)} → ` : ''}{l.new_value ? JSON.stringify(l.new_value) : ''}</span> },
          { key: 'reason', label: 'Reason' },
        ]} />
      )}
    </div>
  )
}
