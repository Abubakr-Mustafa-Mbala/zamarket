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
  const css = readFileSync('src/work-theme.css', 'utf8')
  assert.doesNotMatch(css, /btn\.primary/)
  for (const line of css.split('\n').filter((l) => l.startsWith('.shell') || l.startsWith('@'))) assert.match(line, /\.shell/)
})
