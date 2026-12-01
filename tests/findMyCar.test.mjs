import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')
const sql = read('supabase/migrations/20261201a_find_my_car_REVIEW.sql')

test('find my car: buyers ask, see what matches now, and their request is kept', () => {
  const page = read('src/pages/public/Find.jsx')
  assert.match(page, /rpc\('submit_buyer_request'/)
  assert.match(page, /We use your number only to tell you about this request/)
  assert.match(page, /over your budget/)
  const app = read('src/App.jsx')
  assert.match(app, /path="\/find\/:kind"/)
  assert.match(app, /path="\/find\/stop\/:code"/)
  assert.match(read('src/pages/public/Motors.jsx'), /Find my car/)
  assert.match(read('src/pages/public/Marketplace.jsx'), /\/find\/product/)
  assert.match(read('netlify/functions/sitemap.js'), /\/find\/car/)
  assert.match(read('public/robots.txt'), /Disallow: \/find\/stop/)
})

test('matching: rule-based, explained, never an unavailable item, budget stated', () => {
  assert.match(sql, /if p\.status <> 'published'/)
  assert.match(sql, /stock_available, 0\) <= 0 then return null/)
  assert.match(sql, /over your budget/)
  assert.match(sql, /budget_max \* 1\.15/)
  assert.match(sql, /unique \(request_id, product_id\)/)            // never twice
  assert.match(sql, /create trigger trg_buyer_match after insert or update of status, price, page, name, stock_available on public\.products/)
  assert.match(sql, /exception when others then   -- matching must never stop a product being saved/)
})

test('privacy and consent: staff-only, the buyer can stop, email only when they want it', () => {
  assert.match(sql, /revoke all on public\.buyer_requests, public\.buyer_matches, public\.automation_runs from anon/)
  assert.match(sql, /using \(is_staff\(\) or can_market\(\)\)/)
  assert.match(sql, /if q\.notify and coalesce\(q\.email, ''\) <> ''/)
  assert.match(sql, /create or replace function public\.stop_buyer_request/)
  assert.match(read('src/pages/public/Find.jsx'), /a button \(not on page load\)/i)
  assert.match(read('src/pages/marketing/Wanted.jsx'), /Nothing here sends a message by itself/)
})

test('automatic jobs run on the server and are logged', () => {
  assert.match(sql, /create or replace function public\.run_growth_jobs/)
  assert.match(sql, /insert into automation_runs/)
  assert.match(read('netlify/functions/alert-tick.js'), /rpc\/run_growth_jobs/)
  assert.match(sql, /'key', 'buyer_matches'/)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 44 of 47 — 20261201a_find_my_car_REVIEW\.sql/)
})
