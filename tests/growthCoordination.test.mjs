import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const migration = readFileSync('supabase/migrations/20261202d_growth_coordination_REVIEW.sql', 'utf8')

test('the complete campaign coordination migration is included in the deployment bundle', () => {
  assert.ok(readFileSync('supabase/run-in-supabase.sql', 'utf8').endsWith(migration))
  assert.match(migration, /revoke all on public\.growth_plans, public\.growth_tasks, public\.growth_events from public, anon, authenticated/)
})

test('campaign task approval and linked outcomes are guarded in the database', () => {
  assert.match(migration, /if plan.state <> 'active' or not exists/)
  assert.match(migration, /task.state = 'awaiting_approval' and can_approve\(\) and proof is not null/)
  assert.match(migration, /s\.category = 'ads' and s\.state = 'reserved'/)
  assert.match(migration, /o\.campaign_id = p_campaign and o\.payment_status = 'paid'/)
  assert.match(migration, /lead\.campaign_id is not null and not can_approve\(\)/)
})

test('reservations are idempotent and serialize balance checks on the plan', () => {
  const reserve = migration.split('create or replace function public.reserve_growth_spend')[1].split('create or replace function')[0]
  assert.ok(reserve.indexOf('for update') < reserve.indexOf('into used'))
  assert.match(reserve, /if used \+ amount > plan.approved_budget_zmw then raise exception/)
  assert.match(reserve, /prior.reserved_zmw = amount then return prior.id/)
})

