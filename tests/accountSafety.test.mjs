import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const auth = readFileSync(fileURLToPath(new URL('../src/pages/public/Auth.jsx', import.meta.url)), 'utf8')

test('Google comes first, and email sign-up is its own separate form', () => {
  // Google can put a forgotten password right, so it stays on top. But an
  // approved affiliate with only an iCloud address could not get in at all
  // (24 Dec 2026), so an email account can be made too. The sign-in form
  // itself still never creates an account from a mistyped email.
  assert.doesNotMatch(auth, /supabase\.auth\.signUp\(/)
  assert.match(auth, /<CreateAccount /)
  assert.ok(auth.indexOf('Continue with Google') < auth.indexOf('<CreateAccount '))
  assert.match(auth, /signInWithOAuth\(\{/)
})

test('people who already have a password can still sign in', () => {
  // Removing password sign-in would lock out every existing account,
  // including the founder's own.
  assert.match(auth, /signInWithPassword\(\{ email, password: f\.password \}\)/)
  assert.match(auth, /autoComplete="current-password"/)
  assert.doesNotMatch(auth, /autoComplete=\{mode === 'in' \? 'current-password' : 'new-password'\}/)
})

test('an existing account can attach Google and stop depending on a password', () => {
  assert.match(auth, /linkIdentity\(\{ provider: 'google'/)
  assert.match(auth, /attach Google from your account page/)
})

test('password recovery is always reachable, not hidden behind a mode', () => {
  assert.match(auth, /resetPasswordForEmail/)
  assert.doesNotMatch(auth, /\{mode === 'in' && <form onSubmit=\{requestReset\}/)
})

test('an application never mints a password account', () => {
  // Sellers and affiliates hold money; their account is the one that must
  // not become unrecoverable.
  const apply = auth.slice(auth.indexOf('export function Apply'))
  assert.doesNotMatch(apply, /auth\.signUp\(/)
  assert.match(apply, /signInWithOAuth/)
})

test('ZaMarket never handles a Google password', () => {
  assert.match(auth, /Your Google password is never seen or stored by ZaMarket/)
  // The only password fields belong to ZaMarket's own sign-in and the
  // reset-password page, both through the one PasswordField. Nothing else.
  assert.equal((auth.match(/type="password"/g) || []).length, 0)
  assert.equal((auth.match(/<PasswordField /g) || []).length, 2)
})
