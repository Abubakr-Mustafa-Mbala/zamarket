// Facebook Page, Instagram and Meta ads reporting, through Meta's official
// Graph API, for OUR OWN accounts only: our posts and how they did, and what
// our ads cost and how many WhatsApp chats they started. Nothing here reads
// anyone else's profile, group or Marketplace listing (Meta allows no such
// thing, and we don't try).
//
// Needs, on Netlify: META_ACCESS_TOKEN (a system-user or Page token from
// Meta Business Settings). Optional: META_PAGE_ID (otherwise the first Page
// the token manages), META_AD_ACCOUNT_ID (to read ad spend), META_APP_SECRET
// (signs each call, if the app asks for it), META_GRAPH_VERSION.
import crypto from 'node:crypto'

export const GRAPH_VERSION = () => process.env.META_GRAPH_VERSION || 'v25.0'
const CHAT = /messaging_conversation_started/   // "WhatsApp/Messenger chats started" in ad results

export function metaConfig(env = process.env) {
  const token = String(env.META_ACCESS_TOKEN || '').trim()
  if (!token) return null
  const act = String(env.META_AD_ACCOUNT_ID || '').replace(/^act_/, '').replace(/\D/g, '')
  return { token, pageId: String(env.META_PAGE_ID || '').replace(/\D/g, '') || null, adAccount: act || null, secret: env.META_APP_SECRET || null, version: GRAPH_VERSION() }
}

// One Graph call. Never throws: { data } or { error } (Meta's own message).
export function graph(cfg, fetcher = fetch) {
  return async (path, params = {}, token = cfg.token) => {
    const q = new URLSearchParams({ ...params, access_token: token })
    if (cfg.secret) q.set('appsecret_proof', crypto.createHmac('sha256', cfg.secret).update(token).digest('hex'))
    try {
      const r = await fetcher(`https://graph.facebook.com/${cfg.version}/${path}?${q}`, { signal: AbortSignal.timeout(20000) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || j.error) return { error: (j.error?.message || `Meta answered ${r.status}`).slice(0, 240), code: j.error?.code }
      return { data: j }
    } catch (e) { return { error: /abort|timeout/i.test(String(e?.message)) ? 'Meta did not answer in 20 seconds' : 'Could not reach Meta' } }
  }
}

const valueOf = (ins, name) => {
  const m = (ins?.data || []).find((x) => x.name === name)
  const v = m?.values?.[0]?.value ?? m?.total_value?.value
  return typeof v === 'number' ? v : null
}

// Which Page: the one named, the first the token manages, or the token is a Page token itself.
export async function findPage(g, cfg) {
  const fields = 'id,name,access_token,instagram_business_account{id,username}'
  if (cfg.pageId) {
    const r = await g(cfg.pageId, { fields })
    if (r.data) return { page: r.data }
    return { error: `Page ${cfg.pageId}: ${r.error}` }
  }
  const list = await g('me/accounts', { fields, limit: '5' })
  if (list.data?.data?.length) return { page: list.data.data[0] }
  // a Page token answers /me with the Page itself; a person's token answers with the person
  const me = await g('me', { fields: 'id,name' })
  if (me.data?.id) {
    const asPage = await g(me.data.id, { fields: 'id,name,fan_count,instagram_business_account{id,username}' })
    if (asPage.data && asPage.data.fan_count !== undefined) return { page: asPage.data }
  }
  return { error: list.error || 'This token manages no Facebook Page. Give the system user the Page in Business Settings → Users → System users → Assign assets.' }
}

// Post metrics come and go between API versions, so each is asked for on its
// own and a refused one is simply left empty (never invented).
const FB_METRICS = { post_total_media_view_unique: 'reach', post_media_view: 'views', post_clicks: 'clicks' }
export async function facebookPosts(g, page, token, { limit = 20 } = {}) {
  const r = await g(`${page.id}/posts`, { fields: 'id,message,created_time,permalink_url,shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0),attachments{media_type}', limit: String(limit) }, token)
  if (r.error) return { error: `Facebook posts: ${r.error}`, posts: [] }
  const refused = new Set()
  const posts = []
  for (const p of r.data?.data || []) {
    const row = {
      id: `fb:${p.id}`, kind: p.attachments?.data?.[0]?.media_type || 'post', caption: String(p.message || '').slice(0, 300), url: p.permalink_url || null, posted_at: p.created_time,
      likes: p.reactions?.summary?.total_count ?? null, comments: p.comments?.summary?.total_count ?? null, shares: p.shares?.count ?? null,
    }
    for (const [metric, field] of Object.entries(FB_METRICS)) {
      if (refused.has(metric)) continue
      const ins = await g(`${p.id}/insights`, { metric }, token)
      if (ins.error) { refused.add(metric); continue }
      const v = valueOf(ins.data, metric)
      if (v !== null) row[field] = v
    }
    posts.push(row)
  }
  return { posts, refused: [...refused] }
}

const IG_METRICS = ['reach', 'views', 'saved', 'shares', 'total_interactions']
export async function instagramPosts(g, igId, token, { limit = 20 } = {}) {
  const r = await g(`${igId}/media`, { fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count', limit: String(limit) }, token)
  if (r.error) return { error: `Instagram posts: ${r.error}`, posts: [] }
  const posts = []
  let refused = false
  for (const m of r.data?.data || []) {
    const row = { id: `ig:${m.id}`, kind: m.media_product_type || m.media_type, caption: String(m.caption || '').slice(0, 300), url: m.permalink || null, posted_at: m.timestamp, likes: m.like_count ?? null, comments: m.comments_count ?? null }
    if (!refused && m.media_type !== 'CAROUSEL_ALBUM_CHILD') {
      let ins = await g(`${m.id}/insights`, { metric: IG_METRICS.join(',') }, token)
      if (ins.error) ins = await g(`${m.id}/insights`, { metric: 'reach' }, token)
      if (ins.error) refused = true
      else {
        row.reach = valueOf(ins.data, 'reach'); row.views = valueOf(ins.data, 'views'); row.saves = valueOf(ins.data, 'saved')
        row.shares = valueOf(ins.data, 'shares'); row.interactions = valueOf(ins.data, 'total_interactions')
      }
    }
    posts.push(row)
  }
  return { posts, refused }
}

// Daily ad results for the last 7 days (re-read each time: Meta revises recent days).
export async function adDays(g, adAccount) {
  const acc = await g(`act_${adAccount}`, { fields: 'name,currency' })
  if (acc.error) return { error: `Ad account: ${acc.error}`, days: [] }
  const r = await g(`act_${adAccount}/insights`, { level: 'account', time_increment: '1', date_preset: 'last_7d', fields: 'spend,impressions,clicks,actions', limit: '31' })
  if (r.error) return { error: `Ad results: ${r.error}`, days: [], currency: acc.data.currency, name: acc.data.name }
  const days = (r.data?.data || []).map((d) => ({
    day: d.date_start, spend: Number(d.spend || 0).toFixed(2), clicks: Number(d.clicks || 0), impressions: Number(d.impressions || 0),
    chats: (d.actions || []).filter((a) => CHAT.test(a.action_type)).reduce((n, a) => Math.max(n, Number(a.value || 0)), 0),
  }))
  return { days, currency: acc.data.currency, name: acc.data.name }
}

// Everything, as one payload for social_save. Each part reports for itself,
// so a refused permission on one part doesn't hide the others.
export async function metaSync(cfg, { fetcher = fetch } = {}) {
  const g = graph(cfg, fetcher)
  const parts = {}
  const out = { posts: [], ads: [], parts }
  const found = await findPage(g, cfg)
  if (found.error) { parts.page = found.error }
  else {
    const page = found.page
    out.page_name = page.name
    const token = page.access_token || cfg.token
    const fb = await facebookPosts(g, page, token)
    out.posts.push(...fb.posts)
    parts.page = fb.error || (fb.refused?.length === Object.keys(FB_METRICS).length ? 'ok (likes, comments and shares only: Meta refused reach and views for this token; add the read_insights permission)' : 'ok')
    const ig = page.instagram_business_account
    if (ig?.id) {
      out.ig_name = ig.username || null
      const im = await instagramPosts(g, ig.id, token)
      out.posts.push(...im.posts)
      parts.instagram = im.error || (im.refused ? 'ok (likes and comments only: add the instagram_manage_insights permission for reach and views)' : 'ok')
    } else parts.instagram = 'No Instagram professional account is linked to this Page (Page settings → Linked accounts).'
  }
  if (cfg.adAccount) {
    const ads = await adDays(g, cfg.adAccount)
    out.ads = ads.days; out.currency = ads.currency || null; out.ad_account = ads.name || `act_${cfg.adAccount}`
    parts.ads = ads.error || 'ok'
  } else parts.ads = 'Not connected (add META_AD_ACCOUNT_ID on Netlify once you run ads)'
  const anyOk = Object.values(parts).some((v) => String(v).startsWith('ok'))
  if (!anyOk) out.error = parts.page || parts.ads
  return out
}
