import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { PENDING, PENDING_MAX_AGE_MS, packPending, readPending, resumeTarget } from '../src/lib/pendingApplication.js'

const read = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8')

test('a waiting application never carries a password', () => {
  const raw = packPending({ kind: 'vendor', f: { business_name: 'Sweet Things', password: 'hunter2' }, attribution: {} }, 1000)
  assert.doesNotMatch(raw, /hunter2|password/)
  assert.equal(readPending(raw, 1000).f.business_name, 'Sweet Things')
})

test('a waiting application is sent only while it is fresh', () => {
  const raw = packPending({ kind: 'reseller', f: { full_name: 'Ann' } }, 0)
  assert.ok(readPending(raw, PENDING_MAX_AGE_MS - 1))
  // Abandoned on a shared phone: must not be sent under whoever signs in next.
  assert.equal(readPending(raw, PENDING_MAX_AGE_MS + 1), null)
})

test('rubbish in storage is ignored rather than crashing the app', () => {
  for (const raw of [null, '', 'not json', '{}', '{"kind":"admin","f":{}}', '{"kind":"vendor"}', '{"kind":"vendor","f":"x"}']) {
    assert.equal(readPending(raw), null)
    assert.equal(resumeTarget('/', raw), null)
  }
})

test('someone handed back to the front page is taken to their form', () => {
  const raw = packPending({ kind: 'vendor', f: { business_name: 'A' } }, 0)
  assert.equal(resumeTarget('/', raw, 1), '/apply/vendor')
  assert.equal(resumeTarget('/login', raw, 1), '/apply/vendor')
  // Already there: no redirect loop.
  assert.equal(resumeTarget('/apply/vendor', raw, 1), null)
  // Never pulled out of paying for an order.
  assert.equal(resumeTarget('/checkout', raw, 1), null)
})

test('the app resumes a waiting application wherever Google lands the person', () => {
  const app = read('src/App.jsx')
  assert.match(app, /function useResumeApplication\(\)/)
  assert.match(app, /export default function App\(\) \{\s*useResumeApplication\(\)/)
  // Only for a signed-in person; a visitor is never redirected.
  assert.match(app, /if \(loading \|\| !user\) return/)
  const auth = read('src/pages/public/Auth.jsx')
  assert.match(auth, /localStorage\.setItem\(PENDING, packPending\(/)
  assert.match(auth, /readPending\(localStorage\.getItem\(PENDING\)\)/)
  assert.equal(PENDING, 'zm-pending-apply')
})

test('the application page says what will happen before asking for anything', () => {
  const auth = read('src/pages/public/Auth.jsx')
  const apply = auth.slice(auth.indexOf('export function Apply'))
  assert.match(apply, /className="apply-steps"/)
  // Applying needs no sign-in: Google refuses to sign people in inside the
  // Facebook / Instagram browser, where advert visitors land. The Google
  // login is made after approval, and the Google button is hidden in-app.
  assert.match(apply, /apply_without_account/)
  assert.match(apply, /'Send my application'/)
  assert.match(apply, /FBAN\|FBAV/)
  assert.match(apply, /!user && !inApp &&/)
  assert.doesNotMatch(apply, /: 'Send'\}/)
  // Still no password field on the application itself and no account created with a password.
  assert.doesNotMatch(apply, /type="password"/)
  assert.doesNotMatch(auth, /auth\.signUp\(/)
})

test('the application page keeps its honest statements', () => {
  const apply = read('src/pages/public/Auth.jsx')
  assert.match(apply, /We never store your ID number/)
  assert.match(apply, /There is no salary and no guaranteed earnings/)
  assert.match(apply, /You must own what you sell/)
  // No invented promise about how fast an application is answered.
  assert.doesNotMatch(apply, /within \d+ (hours|days)|same day|instantly approved/i)
})

test('one menu row: no second category rail, Home is in the menu', () => {
  assert.doesNotMatch(read('src/pages/public/Marketplace.jsx'), /<CategoryRail \/>/)
  assert.match(read('src/pages/public/Marketplace.jsx'), /\['\/', 'Home', pathname === '\/'\]/)
})

test('a new seller with no figures yet still gets a dashboard', () => {
  const v = read('src/pages/vendor/Vendor.jsx')
  // vendor_summary returns null for a shop with no history; reading .sales
  // off it took the whole page down.
  assert.match(v, /\.\.\.\(data\.sum \|\| \{\}\)/)
  assert.match(v, /if \(!Array\.isArray\(sum\.reviews\)\) sum\.reviews = \[\]/)
  assert.match(v, /data\.setts = Array\.isArray\(data\.setts\) \? data\.setts : \[\]/)
  // The referral sentence needs a real percentage to print.
  assert.match(v, /Number\(settings\.vendor_referral_pct\) > 0/)
  assert.doesNotMatch(v, /Your link appears once your account is fully set up/)
})

test('an affiliate can copy their link from the first screen', () => {
  const r = read('src/pages/reseller/Reseller.jsx')
  assert.match(r, /function CopyMyLink\(\{ link \}\)/)
  assert.match(r, /<CopyMyLink link=/)
  assert.match(r, /navigator\.clipboard/)
})

test('one application per person: sent once after sign-in, and the database refuses a second', () => {
  const a = read('src/pages/public/Auth.jsx')
  assert.match(a, /if \(sending\.current === key\) return/)
  assert.match(a, /\}, \[user\?\.id, kind\]\)/)
  assert.match(a, /error\?\.code === '23505'/)
  const sql = read('supabase/migrations/20261129b_one_application_per_person_REVIEW.sql')
  assert.match(sql, /create unique index if not exists resellers_one_per_user on resellers \(user_id\) where user_id is not null/)
  assert.match(sql, /order by \(status = 'approved'\) desc/)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 40 of 58 — 20261129b_one_application_per_person_REVIEW\.sql/)
  assert.match(read('src/lib/auth.jsx'), /find\(\(x\) => x\.status === 'approved'\)/)
})

test('coupons can be saved again: no variable named like the id column, one coupon_check', () => {
  const sql = read('supabase/migrations/20261129d_fix_save_coupon_REVIEW.sql')
  assert.match(sql, /returning coupons\.id into cid;/)
  assert.doesNotMatch(sql, /\breturning id into id\b/)
  assert.match(sql, /drop function if exists public\.coupon_check\(text, numeric, uuid\);/)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 42 of 58 — 20261129d_fix_save_coupon_REVIEW\.sql/)
})

test('a failed checkout is kept for the team and the customer can send the order on WhatsApp', () => {
  const c = read('src/pages/public/Checkout.jsx')
  assert.match(c, /ORDER FAILED \(\$\{why\}\)/)
  assert.match(c, /Send this order on WhatsApp instead/)
})

test('the admin top bar has a search that finds any tool (leads, coupons, blog…)', () => {
  const s = read('src/components/AdminSearch.jsx')
  const lists = read('src/lib/adminSearch.js')
  for (const t of ["'leads', 'Leads'", "'coupons', 'Coupons'", "'blog', 'Blog (Journal)'"]) assert.ok(lists.includes(t), t)
  assert.ok(s.includes("e.key === 'k' && (e.ctrlKey || e.metaKey)"))
  assert.match(read('src/components/Shell.jsx'), /<AdminSearch nav=/)
})
