import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildWork, neutral, isViolet } from '../scripts/make-work-theme.mjs'

test('work areas: the grey stylesheet is up to date (run node scripts/make-work-theme.mjs)', () => {
  assert.equal(readFileSync('src/work-theme.css', 'utf8'), buildWork())
})
test('violet turns grey; other colours and the main buttons are left alone', () => {
  assert.ok(isViolet([138, 108, 255]))
  assert.ok(!isViolet([74, 222, 128]))
  assert.equal(neutral('#8A6CFF', 'background'), '#3a3a3a')
  assert.equal(neutral('#22c55e', 'color'), null)
  const css = readFileSync('src/work-theme.css', 'utf8').split('html[data-work="light"] .shell {')[0]
  assert.doesNotMatch(css, /btn\.primary/)
  for (const line of css.split('\n').filter((l) => l.startsWith('.shell') || l.startsWith('@'))) assert.match(line, /\.shell/)
})

test('work areas have a light switch: a soft grey page and white boxes, set before paint', () => {
  const css = readFileSync('src/work-theme.css', 'utf8')
  assert.match(css, /html\[data-work="light"\] body:has\(\.shell\), html\[data-work="light"\] \.shell \{/)
  assert.match(readFileSync('src/components/Shell.jsx', 'utf8'), /<WorkThemeToggle \/>/)
  assert.match(readFileSync('index.html', 'utf8'), /zm-work-theme/)
  // only work pages load it (keeps the shop fast)
  assert.doesNotMatch(readFileSync('src/main.jsx', 'utf8'), /work-theme\.css/)
})

test('a store keeps ready items and pre-orders apart, and each pre-order tile says so', () => {
  const sf = readFileSync('src/components/storefront/VendorStorefront.jsx', 'utf8')
  assert.match(sf, /const preorders = shown\.filter\(\(p\) => p\.fulfilment === 'pre_order'\)/)
  assert.match(sf, /'Available now'/)
  assert.match(readFileSync('src/components/OfferingCard.jsx', 'utf8'), /className="oc-preorder"/)
})

test('shop dark mode: the grey override for old navy boxes is up to date', async () => {
  const { buildShopDark } = await import('../scripts/make-work-theme.mjs')
  assert.equal(readFileSync('src/shop-dark-auto.css', 'utf8'), buildShopDark())
})
