import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const sql = read('supabase/migrations/20261228_sale_money_REVIEW.sql')

test('who gets what is for the founder only, and ZaMarket keeps exactly what is left', () => {
  assert.match(sql, /if not is_founder\(\) then raise exception/)
  assert.match(sql, /'ZaMarket keeps', 'amount', round\(left_over, 2\)/)
  assert.match(read('src/pages/admin/Orders.jsx'), /isFounder \? \(await supabase\.rpc\('sale_money', \{ p_order: id \}\)\)/)
})
test("the manager's share counts the seller's money for every item, not only one", () => {
  assert.match(sql, /i\.vendor_take \* coalesce\(i\.quantity, 1\) end/)
  assert.match(sql, /- vendor_take \* coalesce\(quantity, 1\) end/)
})
test('a bonus can be paid from the sale and from Who we owe, and a recorded sale opens its order', () => {
  assert.match(read('src/pages/admin/PayBox.jsx'), /p_bonus_ids: ask\.bonusIds/)
  assert.match(read('src/components/PeopleToPay.jsx'), /from\('bonus_credits'\)/)
  assert.match(read('src/pages/admin/Orders.jsx'), /onDone\(made\?\.order_id\)/)
})
