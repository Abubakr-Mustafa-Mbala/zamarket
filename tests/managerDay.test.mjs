import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { DAY_STEPS, dayReport, shortSince, stepsFor } from '../src/lib/managerDay.js'

test('every step has a stable unique id, a title and a How', () => {
  const ids = DAY_STEPS.map((s) => s.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const s of DAY_STEPS) { assert.ok(s.title && s.part); assert.ok(Array.isArray(s.how) && s.how.length >= 2) }
  assert.equal(ids.at(-1), 'report')
})

test('the steps cover the whole job: replies, calls, affiliates, posts and Facebook groups', () => {
  const ids = DAY_STEPS.map((s) => s.id)
  for (const id of ['orders', 'whatsapp', 'facebook', 'tiktok', 'questions', 'calls', 'bizcalls', 'welcome', 'affiliates', 'video', 'post', 'groups']) assert.ok(ids.includes(id), id)
  const video = DAY_STEPS.find((s) => s.id === 'video').how.join(' ')
  assert.match(video, /No music/); assert.match(video, /without instruments/); assert.match(video, /Never Quran/)
})

test('live hints read the system counts', () => {
  const c = { orders: 2, unconfirmed: 1, questions: 0, calls: 3, callNames: 'Ann, Bo, Cy', welcome: 0, quiet: 2, groupsJoined: 1, groupsShared: 2 }
  const info = Object.fromEntries(DAY_STEPS.filter((s) => s.info).map((s) => [s.id, s.info(c)]))
  assert.match(info.orders, /1 order not confirmed/)
  assert.equal(info.questions, 'None waiting')
  assert.match(info.calls, /3 people: Ann, Bo, Cy/)
  assert.match(info.affiliates, /2 affiliates/)
  assert.equal(info.groups, '1 joined today, shared in 2 groups today')
})

test('the day report lists numbers and what is not done', () => {
  const done = new Set(['orders', 'whatsapp'])
  const t = dayReport({ firstName: 'Halima', steps: DAY_STEPS, done, counts: { groupsJoined: 2, groupsShared: 1 }, calls: 4, posts: 1, note: 'A buyer wants 5 blenders', groups: 7 })
  assert.match(t, /^Assalamu alaikum Abubakr/)
  assert.match(t, new RegExp(`3 of ${DAY_STEPS.length} steps done`))
  assert.match(t, /People called or messaged: 4/)
  assert.match(t, /joined 2 today, shared in 1 today \(7 in my list\)/)
  assert.match(t, /Not done today:\n- Reply to Facebook/)
  assert.doesNotMatch(t, /- Send your day report/)
  assert.match(t, /Note: A buyer wants 5 blenders/)
})

test('shortSince', () => {
  assert.equal(shortSince(new Date().toISOString()), 'today')
  assert.equal(shortSince(new Date(Date.now() - 86400000 * 1.2).toISOString()), 'yesterday')
})

test('the board shows the checklist first and the SQL keeps rows private', () => {
  const page = fs.readFileSync('src/pages/admin/ManagerToday.jsx', 'utf8')
  assert.ok(page.indexOf('<DayCard live=') < page.indexOf('of-kpis'))
  assert.doesNotMatch(page, /<ManagerDay/)
  const hub = fs.readFileSync('src/pages/marketing/MarketingHub.jsx', 'utf8')
  assert.match(hub, /day: MyDay/)
  assert.match(fs.readFileSync('src/components/Shell.jsx', 'utf8'), /to: '\/admin\/marketing\/day', label: 'My day'/)
  for (const id of ['mt-calls', 'mt-orders', 'mt-welcome']) assert.match(page, new RegExp(`id="${id}"`))
  const sql = fs.readFileSync('supabase/migrations/20261219a_manager_day_REVIEW.sql', 'utf8')
  assert.match(sql, /manager_days enable row level security/)
  assert.match(sql, /manager_groups enable row level security/)
  assert.doesNotMatch(sql, /for (insert|update|delete)/)
  assert.match(sql, /from public, anon/)
})

test('only the steps needed today are shown, plus anything already ticked', () => {
  const none = { unconfirmed: 0, questions: 0, calls: 0, bizCalls: 0, welcome: 0, quiet: 0 }
  const ids = stepsFor(none).map((s) => s.id)
  assert.deepEqual(ids, ['whatsapp', 'facebook', 'tiktok', 'video', 'post', 'groups', 'report'])
  assert.ok(stepsFor({ ...none, questions: 2 }).some((s) => s.id === 'questions'))
  assert.ok(stepsFor(none, new Set(['orders'])).some((s) => s.id === 'orders'))
  assert.equal(stepsFor({ unconfirmed: 1, questions: 1, calls: 1, bizCalls: 3, welcome: 1, quiet: 1 }).length, DAY_STEPS.length)
})

test('a Facebook group is added from one box: a pasted link or a name', async () => {
  const { groupFromInput } = await import('../src/lib/managerDay.js')
  assert.deepEqual(groupFromInput('https://www.facebook.com/groups/lusaka-buy-and-sell/?ref=share'), { name: 'Lusaka Buy And Sell', link: 'https://www.facebook.com/groups/lusaka-buy-and-sell' })
  assert.deepEqual(groupFromInput('m.facebook.com/groups/123456789012'), { name: 'Facebook group 789012', link: 'https://www.facebook.com/groups/123456789012' })
  assert.deepEqual(groupFromInput('  Cars for sale Zambia '), { name: 'Cars for sale Zambia', link: '' })
  assert.deepEqual(groupFromInput(''), { name: '', link: '' })
})

test('finding a decision-maker no longer sends a notification asking to approve or reject', () => {
  const sql = fs.readFileSync('supabase/migrations/20261219b_stop_contact_found_notifications_REVIEW.sql', 'utf8')
  assert.doesNotMatch(sql, /perform notify/)
  assert.match(sql, /kind = 'abm_contact_found' and read_at is null/)
})
