import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('videos given to affiliates: team only, own link per affiliate, no sound files from outside', () => {
  const vm = read('src/pages/admin/VideoMaker.jsx')
  assert.match(vm, /<MyVideos team=\{!affiliate\}/)
  assert.match(vm, /team && v\.status === 'ready' && <button[^>]*>|Give to affiliates/)
  const sql = read('supabase/migrations/20261225_share_kit_REVIEW.sql')
  assert.match(sql, /using \(is_staff\(\) or can_market\(\)\) with check \(is_staff\(\) or can_market\(\)\)/)
  assert.match(sql, /revoke all on public\.share_kit from anon/)
  assert.match(sql, /length\(coalesce\(p_code, ''\)\) >= 24/)
  assert.match(sql, /where k\.active/)
  assert.doesNotMatch(sql, /commission|email|user_id'/)
})

test('the caption leaves our own link out and keeps one place for the affiliate’s', () => {
  const src = read('src/lib/shareKit.js')
  const open = new Function(`const LINK_MARK='{link}';${src.match(/export function openCaption[\s\S]*?\n}\n/)[0].replace('export ', '')};return openCaption`)()
  assert.equal(open('See it: https://zamarket.shop/p/mixer\nNice'), 'See it: {link}\nNice')
  assert.equal(open('Nice'), 'Nice\n\n{link}')
  assert.equal(open(''), '{link}')
  assert.equal((open('zamarket.shop/r/x then www.zamarket.shop/a').match(/\{link\}/g) || []).length, 1)
})
