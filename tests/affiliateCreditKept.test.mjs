import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { attributionFrom, ATTRIBUTION_WINDOW_MS } from '../src/lib/referralExpiry.js'

const now = Date.UTC(2026, 11, 16)
const aff = { type: 'reseller', code: 'moses', at: now - 3 * 86400000 }

test('a later shop, campaign, giveaway or invite link never removes the affiliate', () => {
  for (const touch of [
    { type: 'store', code: 'rasma', at: now - 1000 },
    { type: 'campaign', code: 'office-lunch', at: now - 1000 },
    { type: 'invite', code: 'abc12', at: now - 1000 },
    { type: 'vendor_ref', code: 'rasma', at: now - 1000 },
  ]) {
    const a = attributionFrom(aff, touch, 'whatsapp', now)
    assert.equal(a.referral_code, 'moses')
    assert.equal(a.source, 'reseller:moses')
  }
  const both = attributionFrom(aff, { type: 'store', code: 'rasma', at: now - 1000 }, null, now)
  assert.equal(both.store_ref, 'rasma')
  assert.equal(both.channel, 'marketplace')
})

test('no affiliate, or an expired one, falls back to the other link', () => {
  const old = { ...aff, at: now - ATTRIBUTION_WINDOW_MS }
  const a = attributionFrom(old, { type: 'campaign', code: 'office-lunch', at: now - 1000 }, null, now)
  assert.equal(a.referral_code, null)
  assert.equal(a.campaign_code, 'office-lunch')
  assert.equal(a.source, 'campaign:office-lunch')
  assert.equal(attributionFrom(null, null, null, now).source, 'organic')
})

test('only an affiliate link writes the affiliate memory', () => {
  const cart = fs.readFileSync('src/lib/cart.jsx', 'utf8')
  assert.match(cart, /const setRef = \(code\) => setAff\(code\)/)
  for (const fn of ['setStoreRef', 'setCampaign', 'setVendorRef', 'setInvite']) {
    const line = cart.split('\n').find((l) => l.includes(`const ${fn} =`))
    assert.ok(line && !line.includes('setAff'), fn)
  }
})

test('an affiliate shop link opens the shop', () => {
  const app = fs.readFileSync('src/App.jsx', 'utf8')
  assert.match(app, /path="\/r\/:code\/shop\/:store"/)
  const mk = fs.readFileSync('src/pages/public/Marketplace.jsx', 'utf8')
  assert.match(mk, /if \(store\) \{ go\(`\/\$\{store\}`\); return \}/)
  // The short form /r/<code>/<name> is worked out by the database.
  assert.match(mk, /rpc\('ref_target'/)
  assert.match(mk, /storeShareUrl\(window\.location\.origin, store\.slug, sharingRole/)
})
