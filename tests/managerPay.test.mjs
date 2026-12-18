import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { managerRates, managerSections, MANAGER_TICKS } from '../src/lib/managerTerms.js'

const sql = readFileSync(new URL('../supabase/migrations/20261218a_marketing_manager_pay_REVIEW.sql', import.meta.url), 'utf8')

test('the agreement examples match the agreed rates', () => {
  const r = managerRates()
  assert.match(r[0].example, /K60 on a K2,070 blender/)
  assert.match(r[1].example, /K30 on the blender, K506 on a K450,000 car/)
  assert.match(r[2].example, /K4,500 on a K450,000 car/)
})

test('signing needs every tick, and the server checks the same count', () => {
  assert.equal(MANAGER_TICKS.length, 6)
  assert.match(sql, /jsonb_array_length\(p_ticks\) < 6/)
})

test('the work list and the halal rules are written into the agreement', () => {
  const text = managerSections({ day_off: 'Friday', data_allowance: 100 }).flatMap((s) => s.items).join(' ')
  for (const w of ['welcome every new affiliate and seller', 'No music', 'Quran', 'riba', 'gifts, money or commissions', 'Friday', 'K100', 'told in writing at least 7 days']) assert.ok(text.includes(w), w)
  assert.ok(!/\bemployee\b|not a partner/i.test(text))
})

test('nothing is ever taken from the salary: refunds come off later shares only', () => {
  assert.match(sql, /via, pct, amount, status, ready_at\)\s+values \(p_user, s\.id, 'Refunded: '/)
  assert.doesNotMatch(sql, /update managers set salary/)
})

test('shares never count the manager\u2019s own store, purchases or affiliate sales', () => {
  assert.match(sql, /o\.created_by is distinct from p_user/)
  assert.match(sql, /not coalesce\(i\.vendor_id = any\(my_vendors\), false\)/)
  assert.match(sql, /c\.reseller_id = any\(my_res\)/)
})
