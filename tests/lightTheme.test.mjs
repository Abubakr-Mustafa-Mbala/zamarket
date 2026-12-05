import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { buildLight, flip, flipValue } from '../scripts/make-light-theme.mjs'

test('light theme file is up to date with the dark stylesheets', () => {
  assert.equal(readFileSync('src/light-theme.css', 'utf8'), buildLight(),
    'Run: node scripts/make-light-theme.mjs')
})

test('light theme only applies when the visitor picks it', () => {
  const css = readFileSync('src/light-theme.css', 'utf8')
  const rules = css.split('}').filter((r) => r.includes('{') && !/^\s*(\/\*[\s\S]*?\*\/\s*)?@/.test(r.trim()))
  for (const r of rules) {
    const sel = r.slice(0, r.indexOf('{')).replace(/\/\*[\s\S]*?\*\//g, '').trim()
    if (!sel || sel.startsWith('@')) continue
    for (const part of sel.split(',')) assert.match(part.trim(), /^html\[data-theme="light"\]/, sel)
  }
})

test('dark surfaces turn light, light text turns dark, dark text stays dark', () => {
  const lum = ([r, g, b]) => (r + g + b) / 3
  assert.ok(lum(flip([12, 14, 22], 'background')) > 240)
  assert.ok(lum(flip([245, 244, 255], 'color')) < 70)
  assert.ok(lum(flip([20, 22, 30], 'color')) < 80)
  assert.ok(lum(flip([255, 255, 255], 'background')) > 240)
})

test('no pale lilac or pink washes on white', () => {
  assert.match(flipValue('rgba(138,108,255,.32)', 'background'), /^rgba\(20,20,30,/)
  const [r, g, b] = flipValue('#e9e1ff', 'background').match(/[0-9a-f]{2}/gi).map((h) => parseInt(h, 16))
  assert.ok(Math.max(r, g, b) - Math.min(r, g, b) < 12, 'grey, not lilac')
})

test('var(--black) is a token, not the colour black', () => {
  assert.equal(flipValue('var(--black)', 'background'), null)
})

test('the shop has a light/dark switch, work areas stay dark', () => {
  const m = readFileSync('src/pages/public/Marketplace.jsx', 'utf8')
  assert.match(m, /<ThemeToggle \/>/)
  const t = readFileSync('src/lib/theme.js', 'utf8')
  assert.match(t, /WORK_AREA = \/\^\\\/\(admin\|vendor\|sell\|marketing\)/)
  assert.match(readFileSync('index.html', 'utf8'), /zm-theme/)
})
