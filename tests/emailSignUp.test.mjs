import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkNewAccount, readSignUp, MIN_PASSWORD } from '../src/lib/signUp.js'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const good = 'a'.repeat(MIN_PASSWORD)

test('the form explains a bad email, a short password and a mismatch', () => {
  assert.equal(checkNewAccount({ email: 'ana', password: good, confirm: good }).field, 'email')
  assert.match(checkNewAccount({ email: 'ana@icloud.com', password: 'short', confirm: 'short' }).message, /too short/)
  assert.equal(checkNewAccount({ email: 'ana@icloud.com', password: good, confirm: `${good}x` }).field, 'confirm')
  assert.equal(checkNewAccount({ email: ' ana@icloud.com ', password: good, confirm: good }), null)
})

test('an email that already has an account is said plainly, confirmation on or off', () => {
  assert.equal(readSignUp({ error: { status: 422, code: 'user_already_exists', message: 'User already registered' } }).state, 'taken')
  assert.equal(readSignUp({ data: { user: { identities: [] }, session: null } }).state, 'taken')
})

test('a Gmail address must use Google; any other email may use a password', () => {
  assert.match(checkNewAccount({ email: 'Ana@Gmail.com ', password: good, confirm: good }).message, /Google/)
  assert.equal(checkNewAccount({ email: 'ana@school.edu.zm', password: good, confirm: good }), null)
  for (const p of ['src/pages/public/Join.jsx', 'src/pages/public/Auth.jsx']) assert.match(read(p), /<CreateAccount [^>]*onGoogle=\{google\}/)
})

test('signed in at once, or told to check the inbox', () => {
  assert.equal(readSignUp({ data: { user: {}, session: {} } }).state, 'in')
  assert.equal(readSignUp({ data: { user: { identities: [{}] }, session: null } }).state, 'check')
  assert.match(readSignUp({ error: { status: 0, message: 'Failed to fetch' } }).message, /connection/)
})

test('the join link offers Google and email, and comes back to the same link', () => {
  const join = read('src/pages/public/Join.jsx')
  assert.match(join, /<CreateAccount back=\{`\/join\/\$\{code\}`\}/)
  assert.match(join, /Continue with Google/)
  assert.match(join, /claim_partner_invite/)
})

test('an unproven email never receives a staff or founder role', () => {
  const sql = read('supabase/migrations/20261224_email_signup_safe_roles_REVIEW.sql')
  assert.match(sql, /proven boolean := coalesce\(new\.raw_app_meta_data->>'provider', 'email'\) <> 'email'/)
  assert.match(sql, /if not proven then\s+new_role := 'customer';/)
})
