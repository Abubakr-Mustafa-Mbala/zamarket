import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const page = readFileSync('src/pages/public/Marketplace.jsx', 'utf8')
const css = readFileSync('src/home-rows.css', 'utf8')
const main = readFileSync('src/main.jsx', 'utf8')

test('home page shows nothing twice', () => {
  assert.match(page, /const fresh = justAdded\(nonFood, 24\)\.filter\(\(p\) => !shownSet\.has\(p\.id\)\)/)
  assert.match(page, /\.filter\(\(p\) => !shownSet\.has\(p\.id\) && !freshIds\.has\(p\.id\)\)/)
})

test('rows end with a fill tile instead of blank space', () => {
  assert.match(page, /function FillTile\(/)
  assert.match(css, /grid-column: span var\(--g4\)/)
  assert.match(css, /grid-column: span var\(--g2\)/)
  assert.ok(main.includes("import './home-rows.css'"))
})
