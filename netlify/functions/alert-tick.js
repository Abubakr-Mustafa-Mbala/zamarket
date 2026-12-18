import { buildDoc, docFilename } from '../../src/lib/pdfDocs.js'
// Every two minutes: tell people about new work on their phone, and send the
// emails the database has queued.
//
// Phone alerts: each new notification (see notifications in the database)
// becomes a phone alert that opens that exact item, once. New orders are
// announced the moment they arrive by /api/order-alert instead.
//
// Emails: affiliate or seller approved, an order for a seller to prepare, a
// payout sent. Off until RESEND_API_KEY is set in Netlify.

// Up to three phone alerts per person per run, each opening its own item;
// more than that becomes one summary that opens the bell's list.
export function pushPayloads(items) {
  const list = items || []
  const one = (n) => ({ title: n.title, body: n.body || 'Open ZaMarket to see it.', url: n.link || '/admin', tag: `zm-${n.id}`, urgent: n.tone === 'urgent' })
  if (list.length <= 3) return list.map(one)
  return [
    ...list.slice(0, 2).map(one),
    { title: `${list.length - 2} more things need you`, body: list.slice(2, 5).map((n) => n.title).join(' · '), url: '/admin?bell=1', tag: 'zm-more', urgent: list.slice(2).some((n) => n.tone === 'urgent') },
  ]
}

// The PDFs an email carries (receipt, agreements, payout statement), built
// from the same data and code as the download buttons on the site.
export async function buildAttachments(attach, load) {
  if (!Array.isArray(attach) || !attach.length) return []
  const out = []
  for (const a of attach) {
    if (!a?.id || !docFilename(a.type, {})) continue
    const data = await load(a.type, a.id)
    if (!data) throw new Error(`${a.type} ${a.id} not found`)
    const bytes = await buildDoc(a.type, data)
    out.push({ filename: docFilename(a.type, data), content: Buffer.from(bytes).toString('base64') })
  }
  return out
}

async function rest(base, key, path, init = {}) {
  const res = await fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json',
      ...(init.headers || {}),
    },
  })
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  const text = await res.text()
  return text ? JSON.parse(text) : null
}

const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

const DOC_BUTTON = { receipt: 'See your order', agreement: 'Open the agreement online', statement: 'See your payouts' }

export function emailHtml(subject, body, link, site = 'https://zamarket.shop', m = {}) {
  const outreach = m.kind === 'abm_outreach'
  const btn = (label) => `<p style="margin:18px 0 20px"><a href="${esc(site + link)}" style="display:inline-block;background:#7c3aed;color:#fff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px">${label}</a></p>`
  const full = link ? site + link : ''
  let placed = false
  // Outreach reads like a letter: bullet lines become a real list (the words before ":" in bold),
  // the menu address becomes a button where it stands, and other addresses become links.
  const linkify = (t) => t.replace(/(https?:\/\/[^\s<]+|[\w.+-]+@[\w-]+\.[\w.]+)/g, (u) => `<a href="${u.includes('@') && !u.startsWith('http') ? 'mailto:' + u : u}" style="color:#7c3aed">${u}</a>`)
  const block = (p) => {
    const lines = p.split('\n')
    if (outreach && lines.every((l) => /^\s*[-*•]\s+/.test(l))) {
      return `<ul style="margin:0 0 16px;padding-left:20px;line-height:1.55">${lines.map((l) => { const t = esc(l.replace(/^\s*[-*•]\s+/, '')); const i = t.indexOf(':'); return `<li style="margin:0 0 8px">${i > 0 && i < 60 ? `<b>${t.slice(0, i + 1)}</b>${t.slice(i + 1)}` : t}</li>` }).join('')}</ul>`
    }
    if (outreach && full && lines.some((l) => l.trim() === full)) {
      placed = true
      const rest = lines.filter((l) => l.trim() !== full).join('\n')
      return `${rest ? `<p style="margin:0 0 4px;line-height:1.55">${linkify(esc(rest)).replace(/\n/g, '<br>')}</p>` : ''}${btn('See the menu')}`
    }
    return `<p style="margin:0 0 14px;line-height:1.55">${outreach ? linkify(esc(p)) .replace(/\n/g, '<br>') : esc(p).replace(/\n/g, '<br>')}</p>`
  }
  const paras = String(body || '').split(/\n{2,}/).map(block).join('')
  const button = link && !placed ? `<p style="margin:22px 0 6px"><a href="${esc(site + link)}" style="display:inline-block;background:#7c3aed;color:#fff;text-decoration:none;font-weight:700;padding:12px 20px;border-radius:999px">${outreach ? 'See the menu and prices' : (DOC_BUTTON[m.kind] || 'Open ZaMarket')}</a></p>` : ''
  const foot = outreach
    ? `ZaMarket · Lusaka · zamarket.shop<br>You are receiving this because ${esc(m.to_email || 'this address')} is listed publicly as a contact for your organisation.${m.unsubscribe ? ` <a href="${esc(m.unsubscribe)}" style="color:#8a7fa3">Unsubscribe</a> or reply STOP and we will not email you again.` : ' Reply STOP and we will not email you again.'}`
    : DOC_BUTTON[m.kind] ? 'ZaMarket · zamarket.shop · hello@zamarket.shop · WhatsApp 096 189 0260<br>This email and its PDF are your record. Keep them.'
    : 'ZaMarket · zamarket.shop · You can turn emails off from the bell in your dashboard.'
  return `<!doctype html><html><body style="margin:0;background:#f4f1fa;font-family:Arial,Helvetica,sans-serif;color:#1b1430">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<div style="font-weight:800;font-size:20px;margin-bottom:14px"><span style="color:#7c3aed">Za</span>Market</div>
<div style="background:#fff;border-radius:16px;padding:24px;border:1px solid #e6def7">
${outreach ? '' : `<h1 style="font-size:20px;margin:0 0 14px">${esc(subject)}</h1>`}${paras}${button}</div>
<p style="color:#8a7fa3;font-size:12px;line-height:1.5;margin-top:14px">${foot}</p>
</div></body></html>`
}

// The plain-text twin of an email, with the same unsubscribe line for outreach.
export function emailText(m) {
  const link = m.link ? `\n\nhttps://zamarket.shop${m.link}` : ''
  const stop = m.kind === 'abm_outreach' ? `\n\n--\nYou are receiving this because ${m.to_email} is listed publicly as a contact for your organisation. ${m.unsubscribe ? `Unsubscribe: ${m.unsubscribe} or reply STOP.` : 'Reply STOP and we will not email you again.'}` : ''
  return `${m.body}${m.kind === 'abm_outreach' ? '' : link}${stop}`
}

export default async function alertTick() {
  const base = process.env.VITE_SUPABASE_URL
  const service = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!base || !service) return new Response('not configured', { status: 200 })
  const out = { push: null, email: null }
  // ---- Automatic growth jobs ------------------------------------------------
  // Matching new listings to waiting buyers happens the moment a listing is
  // saved (in the database). This is the safety net and the clean-up: expire
  // old requests, re-check anything changed today. It runs every 15 minutes
  // at most (the database skips the rest) and logs each run.
  try { out.growth = await rest(base, service, 'rpc/run_growth_jobs', { method: 'POST', body: '{}' }) } catch (e) { out.growth = { error: String(e.message || e).slice(0, 200) } }

  // ---- Notifications ------------------------------------------------------
  // Daily follow-up reminder (from 07:00) and tidying old ones.
  try { out.notif = await rest(base, service, 'rpc/notif_tick', { method: 'POST', body: '{}' }) } catch (e) { out.notif = { error: String(e.message || e).slice(0, 200) } }

  // ---- Phone alerts -------------------------------------------------------
  // One phone alert per new notification, opening that exact item. New
  // orders were already announced the moment they were placed (order-alert).
  const pub = process.env.VAPID_PUBLIC_KEY
  const priv = process.env.VAPID_PRIVATE_KEY
  if (pub && priv) {
    try {
      const { default: webpush } = await import('web-push')
      webpush.setVapidDetails(process.env.VAPID_CONTACT || 'mailto:hello@zamarket.shop', pub, priv)
      const pending = await rest(base, service, 'rpc/notif_to_push', { method: 'POST', body: '{}' }) || []
      const users = [...new Set(pending.map((n) => n.user_id))]
      const subs = users.length ? await rest(base, service, `push_subscriptions?select=id,user_id,endpoint,p256dh,auth&user_id=in.(${users.join(',')})`) : []
      const dead = []
      let sent = 0
      for (const uid of users) {
        const mine = pending.filter((n) => n.user_id === uid)
        for (const payload of pushPayloads(mine)) {
          await Promise.all((subs || []).filter((s) => s.user_id === uid).map(async (s) => {
            try {
              await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { TTL: 3600, urgency: payload.urgent ? 'high' : 'normal' })
              sent += 1
            } catch (e) {
              if (e?.statusCode === 404 || e?.statusCode === 410) dead.push(s.id)
            }
          }))
        }
      }
      if (pending.length) await rest(base, service, 'rpc/notif_pushed', { method: 'POST', body: JSON.stringify({ p_ids: pending.map((n) => n.id) }) }).catch(() => {})
      if (dead.length) await rest(base, service, `push_subscriptions?id=in.(${[...new Set(dead)].join(',')})`, { method: 'DELETE' }).catch(() => {})
      out.push = { notifications: pending.length, users: users.length, sent, removed: dead.length }
    } catch (e) { out.push = { error: String(e.message || e) } }
  }

  // ---- Emails -------------------------------------------------------------
  const resend = process.env.RESEND_API_KEY
  if (resend) {
    try {
      // automatic first emails to offices (at most one per run, weekdays in office hours)
      try { out.outreach = await rest(base, service, 'rpc/abm_auto_email', { method: 'POST', body: '{}' }) } catch (e) { out.outreach = { error: String(e.message || e).slice(0, 200) } }
      // a note on every run, so the Emails sent tab can show the scheduler is alive and why nothing went out
      await rest(base, service, 'job_heartbeats?on_conflict=key', {
        method: 'POST', headers: { prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify({ key: 'office_emails', at: new Date().toISOString(), result: out.outreach }),
      }).catch(() => {})
      const queue = await rest(base, service, 'email_outbox?select=*&sent_at=is.null&attempts=lt.5&order=id&limit=25')
      let sent = 0
      const load = (type, id) => (['employment', 'mpay'].includes(type)
        ? rest(base, service, 'rpc/manager_doc_data', { method: 'POST', body: JSON.stringify({ p_type: type, p_id: id }) })
        : rest(base, service, 'rpc/document_data', { method: 'POST', body: JSON.stringify({ p_type: type, p_id: id }) }))
      for (const m of queue || []) {
        let attachments = []
        try { attachments = await buildAttachments(m.attach, load) } catch (e) {
          // never send a document email without its document: try again next run
          await rest(base, service, `email_outbox?id=eq.${m.id}`, { method: 'PATCH', body: JSON.stringify({ attempts: m.attempts + 1, error: ('PDF: ' + String(e.message || e)).slice(0, 500) }) }).catch(() => {})
          continue
        }
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { authorization: `Bearer ${resend}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            from: process.env.ALERT_FROM || 'ZaMarket <hello@zamarket.shop>',
            to: [m.to_email],
            reply_to: process.env.REPLY_TO || undefined,
            subject: m.subject,
            text: emailText(m),
            html: emailHtml(m.subject, m.body, m.link, undefined, m),
            ...(attachments.length ? { attachments } : {}),
            ...(m.kind === 'abm_outreach' && m.unsubscribe ? { headers: { 'List-Unsubscribe': `<${m.unsubscribe}>, <mailto:hello@zamarket.shop?subject=STOP>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } } : {}),
          }),
        })
        const patch = res.ok ? { sent_at: new Date().toISOString(), error: null } : { attempts: m.attempts + 1, error: (await res.text()).slice(0, 500) }
        if (res.ok) sent += 1
        await rest(base, service, `email_outbox?id=eq.${m.id}`, { method: 'PATCH', body: JSON.stringify(patch) }).catch(() => {})
      }
      out.email = { queued: (queue || []).length, sent }
    } catch (e) { out.email = { error: String(e.message || e) } }
  }

  return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
}

export const config = { schedule: '*/2 * * * *' }
