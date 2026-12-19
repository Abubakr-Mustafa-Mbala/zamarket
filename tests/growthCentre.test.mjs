import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { WORKSPACES, QUICK, HELP, ALL_TOOLS, toolByKey, searchTools } from '../src/lib/marketingTools.js'
import { flowStages, channelShares, jobState, niceMax } from '../src/lib/command.js'

const hub = fs.readFileSync('src/pages/marketing/MarketingHub.jsx', 'utf8')
const app = fs.readFileSync('src/App.jsx', 'utf8')
const traffic = fs.readFileSync('src/pages/admin/Traffic.jsx', 'utf8')
const css = fs.readFileSync('src/growth-centre.css', 'utf8')
const sections = [...hub.match(/const SECTIONS = \[([\s\S]*?)\n\]/)[1].matchAll(/\['([^']*)'/g)].map((m) => m[1])

const command = fs.readFileSync('src/pages/marketing/Command.jsx', 'utf8')
const ccss = fs.readFileSync('src/command.css', 'utf8')

test('six desks named by the job, in working order', () => {
  assert.deepEqual(WORKSPACES.map((w) => w.name), ['Answer & follow up', 'Find customers', 'Create & promote', 'Shop window & offers', 'Affiliates & sellers', 'Results'])
  assert.deepEqual(WORKSPACES.map((w) => w.tone), ['purple', 'blue', 'pink', 'amber', 'green', 'violet'])
})

test('each tool lives in exactly one desk', () => {
  const keys = ALL_TOOLS.map((t) => t.key)
  assert.equal(new Set(keys).size, keys.length)
  const paths = ALL_TOOLS.map((t) => t.to)
  assert.equal(new Set(paths).size, paths.length)
})

test('the manager never sees a money tool on the command centre', () => {
  assert.match(command, /seesMoney \|\| !t\.money/)
  for (const k of ['coupons', 'referrals', 'spend']) assert.equal(toolByKey(k).money, true, k)
})

test('every marketing section is reachable from a workspace or the guide', () => {
  const linked = new Set([...ALL_TOOLS, ...HELP].map((t) => t.to.split('#')[0].replace(/^\/admin\/marketing\/?/, '')))
  // 'requests' (seller ad requests) is switched off for now: AD_REQUESTS_ON
  for (const s of sections.filter(Boolean)) if (s !== 'requests') assert.ok(linked.has(s), `section "${s}" has no tool link`)
})

test('every tool link points at a real route', () => {
  for (const t of ALL_TOOLS) {
    const path = t.to.split('#')[0]
    if (path.startsWith('/admin/marketing')) { assert.ok(sections.includes(path.replace(/^\/admin\/marketing\/?/, '')), t.to); continue }
    const leaf = path.replace('/admin/', '')
    assert.ok(app.includes(`path="${leaf}"`), `no route for ${t.to}`)
  }
})

test('quick shortcuts all exist', () => {
  for (const k of QUICK) assert.ok(toolByKey(k), k)
})

test('the flow counts each stage once and links to the right desk', () => {
  const acc = ['discovered', 'researched', 'message_ready', 'sent', 'replied', 'won', 'lost', 'disqualified'].map((stage) => ({ stage }))
  const leads = ['new', 'new', 'contacted', 'engaged', 'won', 'lost'].map((stage) => ({ stage }))
  const [biz, buyers] = flowStages(acc, leads, 9)
  assert.deepEqual(biz.stages.map((s) => s.n), [2, 1, 1, 1, 1])
  assert.deepEqual(buyers.stages.map((s) => s.n), [9, 2, 1, 1, 1])
  for (const s of [...biz.stages, ...buyers.stages]) assert.ok(sections.includes(s.to.replace('/admin/marketing/', '')), s.to)
})

test('channel shares: top four keep their colour, the rest fold into Other', () => {
  const r = channelShares([{ channel: 'a', inquiries: 5 }, { channel: 'b', inquiries: 3 }, { channel: 'c', inquiries: 1 }, { channel: 'd', inquiries: 1 }, { channel: 'e', inquiries: 1 }, { channel: 'f', inquiries: 1 }, { channel: 'z', inquiries: 0 }])
  assert.deepEqual(r.map((x) => [x.channel, x.slot]), [['a', 1], ['b', 2], ['c', 3], ['d', 4], ['other', 5]])
  assert.equal(Math.round(r.reduce((t, x) => t + x.pct, 0)), 100)
  assert.deepEqual(channelShares([]), [])
})

test('job states in plain words', () => {
  const now = Date.parse('2026-12-02T10:00:00Z')
  assert.equal(jobState({ enabled: false }, now).key, 'off')
  assert.equal(jobState({ enabled: true, last_status: 'running', running_until: '2026-12-02T10:03:00Z' }, now).key, 'running')
  assert.equal(jobState({ enabled: true, last_status: 'running', running_until: '2026-12-02T09:00:00Z', last_ok_at: '2026-12-02T08:00:00Z' }, now).label, 'Done 2 h ago')
  assert.equal(jobState({ enabled: true, last_status: 'timeout' }, now).label, 'Timed out')
  assert.equal(jobState({ enabled: true, last_status: 'skipped' }, now).key, 'waiting')
  assert.equal(jobState({ enabled: true }, now).label, 'Not run yet')
})

test('chart tops are round numbers', () => {
  assert.deepEqual([0, 1, 3, 5, 7, 12, 48, 230].map(niceMax), [1, 1, 5, 5, 10, 20, 50, 500])
})

test('motion on the command centre stops when the reader asks for less motion', () => {
  assert.match(ccss, /prefers-reduced-motion: reduce[\s\S]*cc-pipe\.moving span[\s\S]*animation: none/)
})

test('search finds tools by name and by description', () => {
  assert.ok(searchTools('video').some((t) => t.key === 'videos'))
  assert.ok(searchTools('google').some((t) => t.key === 'seo'))
  assert.equal(searchTools('').length, 0)
})

test('Visitors dashboard uses only real traffic_summary fields, no invented % changes', () => {
  for (const f of ['visitors_today', 'page_views', 'sources', 'pages', 'vehicles', 'funnel', 'products', 'affiliates']) assert.ok(traffic.includes(f), f)
  assert.ok(!/vs last|% from last|previous period/i.test(traffic))
  for (const d of ['Today', '7 days', '30 days', '90 days']) assert.ok(traffic.includes(d), d)
})

test('mobile layout swaps the Motors table for cards', () => {
  assert.match(css, /\.gc-only-wide \{ display: none !important; \}/)
  assert.match(css, /\.gc-only-narrow \{ display: grid !important; \}/)
})

test('seller ad requests are hidden while switched off', async () => {
  const { AD_REQUESTS_ON } = await import('../src/lib/marketingTools.js')
  assert.equal(AD_REQUESTS_ON, false)
  assert.ok(!ALL_TOOLS.some((t) => t.key === 'requests'))
})
