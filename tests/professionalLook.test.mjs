import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const get = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
const auth = get('src/pages/public/Auth.jsx')
const pw = get('src/components/PasswordField.jsx')

test('sign-in page: no template greeting, a real heading', () => {
  assert.doesNotMatch(auth, /Welcome back/)
  assert.match(auth, /Sign in to your account/)
})

test('sign-in email field: right keyboard, no auto-capitals, trimmed, checked on leaving the field', () => {
  assert.match(auth, /type="email" inputMode="email" autoComplete="username"/)
  assert.match(auth, /autoCapitalize="off" autoCorrect="off" spellCheck=\{false\}/)
  assert.match(auth, /const email = f\.email\.trim\(\)/)
  assert.match(auth, /onBlur=\{checkEmail\}/)
  assert.match(auth, /This email is missing an @\./)
})

test('password field: eye toggle, caps lock warning, paste never blocked', () => {
  assert.match(pw, /aria-label=\{shown \? 'Hide password' : 'Show password'\}/)
  assert.match(pw, /Caps Lock is on\./)
  assert.doesNotMatch(pw, /onPaste/)
})

test('a failed sign-in keeps the email, clears the password, and says one plain thing', async () => {
  assert.match(auth, /setF\(\(c\) => \(\{ \.\.\.c, email, password: '' \}\)\)/)
  assert.match(auth, /pwRef\.current\?\.focus\(\)/)
  const src = auth.slice(auth.indexOf('export function signInError'))
  const fn = new Function(`${src.replace('export function', 'return function').replace(/\n}\n?$/, '\n}')}`)()
  assert.equal(fn({ status: 400, message: 'Invalid login credentials' }), 'Email or password is incorrect.')
  assert.equal(fn({ status: 0, message: 'Failed to fetch' }), "We couldn't reach the server. Check your connection and try again.")
  assert.equal(fn({ status: 429, message: 'Too many requests' }), 'Too many attempts. Wait a minute, then try again.')
})

test('the sign-in button shows it is working and cannot double-send', () => {
  assert.match(auth, /if \(busy\) return/)
  assert.match(auth, /Signing in…/)
  assert.match(auth, /disabled=\{busy \|\| !f\.email\.trim\(\) \|\| !f\.password\}/)
})

test('recovery link: same message for every email, resend waits 60 seconds', () => {
  assert.match(auth, /If an account exists for/)
  assert.match(auth, /setWait\(60\)/)
})

test('reset page: one password box with the eye, no confirm box', () => {
  assert.doesNotMatch(auth, /Confirm new password/)
  assert.match(auth, /id="reset-password"/)
})

test('two-step sign-in: the code screen replaces the site until a code is entered', () => {
  const a = get('src/lib/auth.jsx')
  assert.match(a, /getAuthenticatorAssuranceLevel/)
  assert.match(a, /needsCode \? <CodeScreen/)
  const t = get('src/components/TwoStep.jsx')
  assert.match(t, /autoComplete="one-time-code"/)
  assert.match(t, /factorType: 'totp'/)
})

test('two-step sign-in is enforced by the database, not only the screen', () => {
  const sql = get('supabase/migrations/20261205b_two_step_admin_REVIEW.sql')
  assert.match(sql, /auth\.jwt\(\) ->> 'aal'/)
  for (const fn of ['is_staff', 'can_market', 'sees_all_leads', 'is_founder', 'can_approve', 'can_see_budget', 'can_see_earnings', 'is_marketer']) {
    assert.match(sql, new RegExp(`function public\\.${fn}\\(\\)[\\s\\S]*?and public\\.mfa_ok\\(\\);`), fn)
  }
})

test('no decorative gradients or purple glows left in the main stylesheets', () => {
  const css = ['src/premium.css', 'src/styles.css'].map(get).join('\n')
  assert.doesNotMatch(css, /radial-gradient\([^)]*rgba\(1[0-9]{2},\s*[0-9]{2,3},\s*2[0-9]{2},/)
  assert.doesNotMatch(get('src/premium.css'), /\.btn\.primary,\.btn\.buy \{ background:linear-gradient/)
})

test('home page speaks plainly', () => {
  const m = get('src/pages/public/Marketplace.jsx')
  assert.doesNotMatch(m, /Explore products from local sellers/)
  assert.doesNotMatch(m, /Hello, sign in/)
  assert.match(m + get('src/components/Showcase.jsx'), /Lusaka's local marketplace/)
})

test('the openings show the whole marketplace, never one seller', () => {
  const s = get('src/components/Showcase.jsx')
  assert.doesNotMatch(s, /meal_deals/)
})

test('the opening: your chosen photos first, else mixed sellers and kinds, food last', () => {
  const src = get('src/components/Showcase.jsx')
  const body = src.slice(src.indexOf('const isFood'), src.indexOf('// For pages that do not already have the catalogue'))
  const pick = new Function(`${body.replace('export function pickMosaic', 'function pickMosaic')}; return pickMosaic`)()
  const ps = [
    { id: 1, slug: 'hilux', vendor_id: 'a', offering_type: 'vehicle', images: ['1'] },
    { id: 2, slug: 'rav4', vendor_id: 'b', offering_type: 'vehicle', images: ['2'] },
    { id: 3, slug: 'pizza', vendor_id: 'c', category: 'Food & cakes', images: ['3'] },
    { id: 4, slug: 'dress', vendor_id: 'd', category: 'Fashion', images: ['4'] },
    { id: 5, slug: 'nophoto', vendor_id: 'e', category: 'Fashion', images: [] },
  ]
  assert.deepEqual(pick(ps, 4).map((p) => p.id), [1, 4, 2, 3])
  assert.deepEqual(pick(ps, 3, ['pizza', 'rav4']).map((p) => p.id), [3, 2, 4])
})
