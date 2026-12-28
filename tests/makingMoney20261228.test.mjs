import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const sql = read('supabase/migrations/20261228b_are_we_making_money_REVIEW.sql')

test('the answer is for the founder only and takes off every cost', () => {
  assert.match(sql, /if not is_founder\(\) then raise exception/)
  for (const t of ['manager_salary_for', 'manager_payments', 'marketing_spend', 'expenses']) assert.ok(sql.includes(t), t)
  assert.match(sql, /round\(kept - spent, 2\)/)
})
test('the money sum has its own tab; the home dashboard stays as the owner likes it', () => {
  const s = read('src/pages/admin/OfficeToday.jsx')
  for (const x of ['Needs your attention', 'Traffic sources', 'From visit to order', 'Most viewed products']) assert.ok(s.includes(x), x)
  assert.ok(!s.includes('Are we making money?'))
  assert.match(read('src/pages/admin/Finance.jsx'), /\['money', 'Are we making money\?'\]/)
})
test('every rule that can create a payment is written down, with the live number', async () => {
  const s = read('src/lib/moneyRules.js')
  for (const k of ['first_sale_bonus', 'affiliate_repeat_bonus', 'vendor_referral_pct', 'referral_reward', 'manager_direct_goods_pct', 'manager_affiliate_share_pct', 'manager_car_direct_pct', 'delivery_fund_pct', 'lunch_affiliate_pct']) assert.ok(s.includes(k), k)
})
test('affiliates and sellers see their bonuses without asking', () => {
  assert.match(read('src/pages/reseller/Reseller.jsx'), /<BonusList rows=\{bonuses\} \/>/)
  assert.match(read('src/pages/vendor/Vendor.jsx'), /<BonusList rows=\{bonuses\} \/>/)
})
test('a payment picture never receives the name, and only the founder side can pay', () => {
  const s = read('supabase/migrations/20261228c_payment_pictures_REVIEW.sql')
  const fn = s.slice(s.indexOf('function public.payment_proofs'))
  for (const k of ['payee_name', 'payee_phone', 'payee_email', 'reference', 'order_number']) assert.ok(!fn.includes(k), k)
  const pic = read('src/lib/paymentPicture.js')
  assert.ok(!/payee_name|payee_phone/.test(pic))
  assert.match(read('src/pages/marketing/Proof.jsx'), /<PaymentProofs \/>/)
  assert.ok(!/pay_out/.test(read('src/components/PaymentPicture.jsx')))
})
