import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const src = readFileSync('src/pages/marketing/Abm.jsx', 'utf8')
const body = src.slice(src.indexOf('export function emailStatus'), src.indexOf('function EmailPool'))
const emailStatus = new Function(body.replace('export function emailStatus', 'return function emailStatus'))()
const now = Date.parse('2026-12-07T10:00:00Z')
const at = (minsAgo) => new Date(now - minsAgo * 60000).toISOString()
const prof = { on: true, per_day: 20, min_tier: 2, sent_today: 0, ready: 0, emailed: 12, no_email: 5, lower_tier: 30, unsubscribed: 0, ready_if_tier_3: 9 }

test('scheduler stopped: says so, and where to look', () => {
  const s = emailStatus({ last_run: at(180), sending_hours: true, last_result: {}, profiles: [prof] }, now)
  assert.equal(s.tone, 'bad'); assert.match(s.head, /3 hours ago/); assert.match(s.why, /Netlify/)
})
test('running but nothing left to email', () => {
  const s = emailStatus({ last_run: at(1), sending_hours: true, last_result: { emailed: null }, profiles: [prof] }, now)
  assert.equal(s.head, 'No new offices to email')
})
test('outside office hours', () => {
  const s = emailStatus({ last_run: at(1), sending_hours: false, last_result: { skipped: 'outside sending hours' }, profiles: [prof] }, now)
  assert.equal(s.head, 'Waiting for office hours')
})
test('email step failing is shown with the error', () => {
  const s = emailStatus({ last_run: at(1), sending_hours: true, last_result: { error: '500 boom' }, profiles: [prof] }, now)
  assert.equal(s.tone, 'bad'); assert.match(s.why, /500 boom/)
})
test('sending', () => {
  const s = emailStatus({ last_run: at(1), sending_hours: true, last_result: {}, profiles: [{ ...prof, ready: 4 }] }, now)
  assert.match(s.head, /4 offices waiting/)
})
test('the scheduler leaves a note on every run', () => {
  const a = readFileSync('netlify/functions/alert-tick.js', 'utf8')
  assert.match(a, /job_heartbeats\?on_conflict=key/)
})
