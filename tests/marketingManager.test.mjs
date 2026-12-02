// SQL 55: the Marketing manager role (money hidden, founder approves, listings and partners allowed).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DUTIES, DAILY, APPROVALS, NOT_YOURS } from '../src/lib/managerRole.js'

const sql = readFileSync(new URL('../supabase/migrations/20261202a_marketing_manager_REVIEW.sql', import.meta.url), 'utf8')
const shell = readFileSync(new URL('../src/components/Shell.jsx', import.meta.url), 'utf8')
const bundle = readFileSync(new URL('../supabase/run-in-supabase.sql', import.meta.url), 'utf8')

test('money-out keys are recognised, sales are not', () => {
  const re = new RegExp(sql.match(/select k ~ '([^']+)';/)[1])
  for (const k of ['spend', 'ad_spend', 'cost_usd', 'spent_month_usd', 'monthly_budget_usd', 'per_inquiry', 'cost_per_customer', 'earnings', 'earnings_attributed_month', 'owed', 'commission_value', 'boost_pct', 'roas', 'profit']) assert.ok(re.test(k), k)
  for (const k of ['sales', 'revenue', 'orders', 'marketing_sales', 'inquiries', 'goal_zmw', 'price', 'clicks']) assert.ok(!re.test(k), k)
})

test('reports are wrapped so the manager gets them without money, and the originals cannot be called', () => {
  for (const f of ['marketing_overview', 'inquiries_report', 'machine_costs', 'acquisition_revenue', 'campaign_stats', 'product_coverage']) assert.match(sql, new RegExp(`'${f}'`))
  assert.match(sql, /select case when can_see_budget\(\) then %I\(%s\) else mk_strip\(%I\(%s\)\) end/)
  assert.match(sql, /revoke all on function public\.%I\(%s\) from public, anon, authenticated', r\.proname \|\| '_core'/)
  assert.match(sql, /regexp_replace\(coalesce\(b->>'body', ''\), E'\\nCOSTS\\n/)
})

test('budget and spend are founder, ops and finance only; outreach approval is founder or ops', () => {
  assert.match(sql, /role::text in \('founder', 'ops', 'finance'\)/)
  assert.match(sql, /create policy staff_all on public\.marketing_spend for all to authenticated using \(can_see_budget\(\)\)/)
  assert.match(sql, /p_stage = 'outreach_approved' and not can_approve\(\)/)
})

test('listings: the manager adds and edits, never money, stock or go-live', () => {
  assert.match(sql, /for insert to authenticated with check \(is_marketer\(\) and owner_type = 'founder' and vendor_id is null\)/)
  assert.match(sql, /Commission, costs and stock are set by the founder/)
  assert.match(sql, /new\.status = 'published' and old\.status = 'out_of_stock'/)
  assert.doesNotMatch(sql, /for delete to authenticated using \(is_marketer/)
})

test('partners: approve or decline only; no payout or fee fields returned', () => {
  assert.match(sql, /is_marketer\(\) and p_status in \('approved', 'rejected'\)/)
  const fn = sql.slice(sql.indexOf('function public.mk_partners'), sql.indexOf('revoke all on function public.mk_partners'))
  for (const k of ['payout_info', 'fee_pct_override', 'commission', 'settlements']) assert.doesNotMatch(fn, new RegExp(k))
})

test('the manager stays in their workspace', () => {
  const re = new RegExp(shell.match(/export const MARKETER_PATHS = \/(.+)\/\n/)[1])
  for (const p of ['/admin/marketing/inquiries', '/admin/products', '/admin/vehicles/new', '/admin/videos', '/admin/traffic']) assert.ok(re.test(p), p)
  for (const p of ['/admin/finance', '/admin/orders', '/admin/earnings', '/admin/settings', '/admin/team', '/admin/resellers', '/admin/vendors', '/admin/purchases']) assert.ok(!re.test(p), p)
  assert.doesNotMatch(shell.slice(shell.indexOf('const MARKETING_NAV'), shell.indexOf('export const MARKETER_PATHS')), /spend|coupons|referrals/)
})

test('the role guide links only to places the manager can open', () => {
  const re = new RegExp(shell.match(/export const MARKETER_PATHS = \/(.+)\/\n/)[1])
  for (const d of [...DUTIES, ...DAILY]) assert.ok(re.test(d.to), d.to)
  assert.ok(APPROVALS.length >= 4 && NOT_YOURS.length >= 4)
})

test('SQL 55 is included in the bundle', () => {
  assert.match(bundle, /-- SECTION 55 of 58 — 20261202a_marketing_manager_REVIEW\.sql/)
})
