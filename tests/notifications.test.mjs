// SQL 56: notifications, one per event, opening the exact item; read/deleted kept on the server.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { whenText, exactTime, openParam, TODO_HIDDEN } from '../src/lib/notifications.js'

const sql = readFileSync(new URL('../supabase/migrations/20261202b_notifications_REVIEW.sql', import.meta.url), 'utf8')
const bell = readFileSync(new URL('../src/components/ActionBell.jsx', import.meta.url), 'utf8')
const bundle = readFileSync(new URL('../supabase/run-in-supabase.sql', import.meta.url), 'utf8')

test('times read like a person would say them', () => {
  const now = new Date(2026, 11, 2, 9, 0)
  assert.equal(whenText(new Date(2026, 11, 2, 8, 59, 40).toISOString(), now), 'Just now')
  assert.equal(whenText(new Date(2026, 11, 2, 8, 48).toISOString(), now), '12 min ago')
  assert.equal(whenText(new Date(2026, 11, 2, 6, 5).toISOString(), now), 'Today 06:05')
  assert.equal(whenText(new Date(2026, 11, 1, 17, 5).toISOString(), now), 'Yesterday 17:05')
  assert.equal(whenText(new Date(2026, 10, 30, 14, 10).toISOString(), now), 'Mon 14:10')
  assert.equal(whenText(new Date(2026, 9, 3, 9, 0).toISOString(), now), '3 Oct 09:00')
  assert.equal(whenText(new Date(2025, 9, 3, 9, 0).toISOString(), now), '3 Oct 2025')
  assert.equal(whenText(null, now), '')
  assert.match(exactTime(new Date(2026, 11, 2, 8, 42).toISOString()), /^Wed 2 Dec 2026, 08:42$/)
})

test('links open only real ids; vendor ad requests are not a to-do', () => {
  assert.equal(openParam('?tab=sellers&open=77777777-7777-4777-8777-777777777777'), '77777777-7777-4777-8777-777777777777')
  assert.equal(openParam('?open=<script>'), '')
  assert.ok(TODO_HIDDEN.has('ad_requests'))
})

test('every notification links to the exact item', () => {
  for (const link of ["'/admin/orders/' || new.id", "'/admin/marketing/partners?tab=sellers&open=' || new.id", "'/admin/marketing/partners?tab=affiliates&open=' || new.id",
    "'/admin/products?open=' || new.id", "'/admin/deals?open=' || new.id", "'/admin/marketing/wanted?open=' || new.id", "'/admin/marketing/wanted?open=' || new.request_id",
    "'/admin/marketing/discovery?open=' || new.id", "'/admin/marketing/abm?open=' || new.id", "'/admin/marketing/abm?open=' || a.id"]) assert.ok(sql.includes(link), link)
})

test('one per event and person; read and deleted kept in the database; your own only', () => {
  assert.match(sql, /unique \(user_id, dedupe\)/)
  assert.match(sql, /on conflict \(user_id, dedupe\) do nothing/)
  assert.match(sql, /create policy notifications_own on public\.notifications for select to authenticated using \(user_id = auth\.uid\(\)\)/)
  assert.match(sql, /update notifications set read_at = now\(\) where user_id = auth\.uid\(\)/)
  assert.match(sql, /update notifications set archived_at = now\(\)[^;]*where user_id = auth\.uid\(\)/)
  assert.doesNotMatch(bell, /localStorage\.setItem\('zamarket-bell-seen|zamarket-bell-cleared/)
})

test('a notification can never stop the real event, and an email problem never loses it', () => {
  const triggers = sql.match(/create or replace function public\.trg_notif_[a-z_]+\(\) returns trigger[\s\S]*?end \$\$;/g)
  assert.ok(triggers.length >= 14)
  for (const t of triggers) assert.match(t, /exception when others then return new;\nend \$\$;$/)
  assert.match(sql, /begin   -- an email problem never loses the notification itself/)
})

test('the manager hears about marketing, never money; important ones are emailed', () => {
  const roles = sql.slice(sql.indexOf('function public.notif_roles'), sql.indexOf('-- Also emailed'))
  assert.match(roles, /'payout_request'\) then array\['founder', 'finance'\]/)
  assert.doesNotMatch(roles.match(/when p_kind in \('order_new'[^\n]+/)[0], /marketing/)
  for (const k of ['order_new', 'buyer_request_new', 'vendor_applied', 'affiliate_applied', 'payout_request', 'job_failed']) assert.match(sql, new RegExp(`'${k}'[^\\n]*`))
  assert.match(sql, /select p_kind in \('order_new', 'enquiry_new', 'payout_request', 'vendor_applied', 'affiliate_applied', 'buyer_request_new', 'job_failed'/)
})

test('the bell: notifications newest first with time and description; to-do separate', () => {
  assert.match(bell, /supabase\.rpc\('notif_list'/)
  assert.match(bell, /<time className="tiny muted" dateTime=\{n\.at\} title=\{exactTime\(n\.at\)\}>\{whenText\(n\.at\)\}<\/time>/)
  assert.match(bell, /notif_read', \{ p_ids: \[n\.id\] \}/)
  assert.match(bell, /if \(n\.link\) navigate\(n\.link\)/)
  assert.match(bell, /TODO_HIDDEN\.has\(g\.key\)/)
})

test('SQL 56 is included in the bundle', () => {
  assert.match(bundle, /-- SECTION 56 of 58 — 20261202b_notifications_REVIEW\.sql/)
})

test('people see "affiliate", never "reseller"', async () => {
  const { readdirSync, statSync } = await import('node:fs')
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = `${d}/${f}`; return statSync(p).isDirectory() ? walk(p) : [p] })
  const bad = []
  for (const f of [...walk('src'), ...walk('netlify')].filter((f) => /\.(jsx?|mjs)$/.test(f))) {
    const s = readFileSync(f, 'utf8')
    // words a person reads: text between tags, or quoted text containing a space
    for (const m of s.matchAll(/>([^<>{}\n]*\b[Rr]esellers?\b[^<>{}\n]*)</g)) bad.push(`${f}: ${m[1].trim()}`)
    for (const m of s.matchAll(/'([A-Z][^'\n]*)'/g)) if (/\b[Rr]esellers?\b/.test(m[1]) && !s.includes(`named(adminPartners, '${m[1]}')`)) bad.push(`${f}: ${m[1]}`)
  }
  assert.deepEqual(bad, [])
})
