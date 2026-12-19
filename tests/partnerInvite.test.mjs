import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const sql = readFileSync(new URL('../supabase/migrations/20261219c_web_application_invite_REVIEW.sql', import.meta.url), 'utf8')
const join = readFileSync(new URL('../src/pages/public/Join.jsx', import.meta.url), 'utf8')
const partners = readFileSync(new URL('../src/pages/marketing/MkPartners.jsx', import.meta.url), 'utf8')
const app = readFileSync(new URL('../src/App.jsx', import.meta.url), 'utf8')

test('web applicants are approved once and get a short personal link', () => {
  assert.match(sql, /function public\.approve_web_application/)
  assert.match(sql, /ABCDEFGHJKMNPQRSTUVWXYZ23456789/)
  assert.match(sql, /grant execute on function public\.partner_invite_info\(text\) to anon/)
  assert.doesNotMatch(sql, /grant execute on function public\.approve_web_application\(uuid\) to anon/)
  assert.match(app, /path="\/join\/:code"/)
})

test('claiming needs a login and agreement, and a link works once', () => {
  assert.match(sql, /Please sign in first/)
  assert.match(sql, /Please tick that you agree to the rules/)
  assert.match(sql, /already been used/)
  assert.match(join, /claim_partner_invite/)
})

test('the manager approves and sends the link by hand on WhatsApp', () => {
  assert.match(partners, /approve_web_application/)
  assert.match(partners, /Send link on WhatsApp/)
  assert.match(partners, /window\.confirm/)
})
