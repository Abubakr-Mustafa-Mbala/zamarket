import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
const shell = readFileSync(new URL('../src/components/Shell.jsx', import.meta.url), 'utf8')
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8')
test('main font is loaded and not overwritten with a missing one', () => {
  // The shop's one font is DM Sans (set in clean.css), served from this site.
  assert.doesNotMatch(css, /--font: 'Instrument Sans'/)
  assert.match(html, /@font-face\{font-family:'DM Sans'[^}]*\/fonts\/dm-sans-latin-v5\.woff2/)
  assert.match(html, /rel="preload" href="\/fonts\/dm-sans-latin-v5\.woff2"/)
  assert.doesNotMatch(html, /fonts\.googleapis/)
})
test('affiliate mobile navigation prioritizes Home, Promote, Earnings and Academy', () => {
  assert.match(shell, /to: '\/sell\/products', label: 'Promote'/)
  assert.match(shell, /to: '\/sell\/earnings', label: 'Earnings'/)
  assert.match(shell, /to: '\/sell\/training', label: 'Academy'/)
  assert.match(shell, /to: '\/sell\/find-customers', label: 'Promotion studio'/)
})
