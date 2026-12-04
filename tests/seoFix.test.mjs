import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { checkText, fieldsFor } from '../netlify/seo-fix.js'

const facts = { name: 'Samsung Galaxy A15 128GB', description: 'Brand new, sealed.', price_zmw: 2899, seller: 'ZaMarket', city: 'Lusaka', category: 'Phones' }

test('a fix may only use the facts: no new numbers, contacts or claims', () => {
  assert.equal(checkText('seo_title', 'Samsung Galaxy A15 128GB in Lusaka | ZaMarket', facts), null)
  assert.equal(checkText('seo_description', 'Samsung Galaxy A15 with 128GB storage, brand new and sealed, sold on ZaMarket in Lusaka for K2,899. Order online today.', facts), null)
  assert.match(checkText('seo_description', 'Samsung Galaxy A15 with 128GB storage and a 5000mAh battery, sold on ZaMarket in Lusaka for K2,899. Order online today.', facts), /number/)
  assert.match(checkText('seo_description', 'The best Samsung Galaxy A15 128GB in Lusaka, sold on ZaMarket for K2,899, with fast service. Order online today, easy.', facts), /claim/)
  assert.match(checkText('seo_description', 'Samsung Galaxy A15 128GB sold on ZaMarket in Lusaka for K2,899 with free delivery to your door. Order online today.', facts), /claim/)
  assert.match(checkText('seo_description', 'Samsung Galaxy A15 128GB sold on ZaMarket in Lusaka for K2,899. Call 0977 123 456 or order online today, it is easy.', facts), /number|phone/)
  assert.match(checkText('seo_title', 'Samsung', facts), /too short/)
})

test('the AI is asked only for the fields the problems need', () => {
  assert.deepEqual(fieldsFor({ type: 'product', kinds: ['long_title', 'thin'] }), ['seo_title', 'description'])
  assert.deepEqual(fieldsFor({ type: 'post', kinds: ['short_description'] }), ['seo_description'])
  assert.deepEqual(fieldsFor({ type: 'landing', kinds: ['needs_intro'], current: { seo_description: 'short' } }), ['intro', 'seo_description'])
  assert.deepEqual(fieldsFor({ type: 'post', kinds: ['no_canonical'] }), [])
})

test('nothing changes on the site without approval', () => {
  const sql = fs.readFileSync('supabase/migrations/20261204a_seo_ai_fixes_REVIEW.sql', 'utf8')
  assert.match(sql, /if not can_approve\(\) then raise exception/)
  assert.match(sql, /grant execute on function public\.seo_fix_save\(jsonb\) to service_role/)
  assert.doesNotMatch(sql, /grant execute on function public\.seo_fix_save\(jsonb\) to authenticated/)
})
