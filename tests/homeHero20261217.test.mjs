import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const hero = readFileSync('src/components/Showcase.jsx', 'utf8')
const css = readFileSync('src/home-hero.css', 'utf8')
const main = readFileSync('src/main.jsx', 'utf8')

test('each top photo on the home page shows its name and price', () => {
  assert.match(hero, /className="mosaic-cap"/)
  assert.match(hero, /<span className="mosaic-name">\{p\.name\}<\/span>/)
  assert.match(hero, /Number\(p\.price\) > 0 && <span className="mosaic-price">\{money\(p\.price\)\}<\/span>/)
  // The sign-in page uses the same photos without links, and gets no labels.
  assert.match(hero, /: <span key=\{p\.id \|\| p\.slug\} className="mosaic-tile"><img/)
})

test('the top section says how buying works, in three short facts', () => {
  assert.match(hero, /<p>Cars and goods from businesses across Lusaka\.<\/p>/)
  assert.match(hero, /We call to confirm before you pay/)
  assert.match(hero, /Delivered by ZaMarket/)
  assert.match(hero, /Help if something goes wrong/)
})

test('light mode stays black and white, and the gap under the section is single', () => {
  assert.match(css, /html\[data-theme="light"\] \.shop \.home-hero-facts svg \{ color: #111; \}/)
  assert.match(css, /\.shop \.home > \.home-hero \{ margin-bottom: 0; \}/)
  assert.ok(main.indexOf("import './home-hero.css'") > main.indexOf("import './light-theme.css'"))
})
