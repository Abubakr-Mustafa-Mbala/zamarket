import test from 'node:test'
import assert from 'node:assert/strict'
import { recruitmentAttribution } from '../src/lib/affiliateRecruitment.js'

test('a Meta ad applicant is recorded as metaads, not other/organic', () => {
  assert.deepEqual(recruitmentAttribution('utm_source=fb&utm_medium=paid&utm_campaign=52567108045365'), { source: 'metaads', campaign: '52567108045365' })
  assert.equal(recruitmentAttribution('src=metaads').source, 'metaads')
  assert.equal(recruitmentAttribution('', 'metaads').source, 'metaads')
})

test('organic sources keep working as before', () => {
  assert.deepEqual(recruitmentAttribution('utm_source=whatsapp&utm_campaign=affiliate_launch'), { source: 'whatsapp', campaign: 'affiliate_launch' })
  assert.deepEqual(recruitmentAttribution(''), { source: 'direct', campaign: 'organic' })
})
