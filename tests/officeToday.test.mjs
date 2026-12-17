import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync('src/App.jsx', 'utf8')
const page = readFileSync('src/pages/admin/OfficeToday.jsx', 'utf8')
const css = readFileSync('src/office.css', 'utf8')
const shell = readFileSync('src/components/Shell.jsx', 'utf8')

test('the admin opens on the office (Today); the old overview stays as Money overview', () => {
  assert.match(app, /: <OfficeToday \/>/)
  assert.match(app, /path="money" element=\{<Dashboard \/>\}/)
  assert.match(shell, /\{ to: '\/admin\/money', label: 'Money overview' \}/)
})

test('the office reads everything from office_today in one call, for 7, 28 or 90 days', () => {
  assert.match(page, /supabase\.rpc\('office_today', \{ p_days: days \}\)/)
  assert.match(page, /const PERIODS = \[\[7, '7 days'\], \[28, '28 days'\], \[90, '90 days'\]\]/)
})

test('the office uses the site theme only: no glows, and colour only in the sources palette', () => {
  assert.doesNotMatch(css.replace(/\.office \{ --src-0[^}]*\}/, ''), /#[0-9a-f]{3,8}\b/i)
  assert.doesNotMatch(css, /box-shadow|radial-gradient/)
})

test('the workspace menu shows the ZaMarket logo, not a letter', () => {
  assert.match(shell, /<span className="workspace-mark logo"><BrandMark size=\{30\} \/><\/span>/)
})
