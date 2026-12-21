import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const read = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8')

test("a seller's Overview asks only for product columns that exist", () => {
  const src = read('src/pages/vendor/Vendor.jsx')
  assert.doesNotMatch(src, /select\('id,name,status,images,category,featured,rating,fulfilment'\)/)
  assert.match(src, /select\('id,name,status,images,category,fulfilment'\)/)
})

test('a manager who also owns a shop is switched to the view a link belongs to', () => {
  const src = read('src/App.jsx')
  const guard = src.slice(src.indexOf('function Guard('), src.indexOf('\n}\n', src.indexOf('function Guard(')))
  assert.match(guard, /hasStore/)
  assert.match(guard, /setAsStore\(false\)/)
  assert.match(guard, /setAsStore\(true\)/)
  assert.match(guard, /if \(loading \|\| toManager \|\| toShop\)/)
})
