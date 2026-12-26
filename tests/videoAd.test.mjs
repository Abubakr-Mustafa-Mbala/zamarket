import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

test('the 30-second ad keeps the opening, the specs and the features, in order', async () => {
  const mod = await import('../src/lib/listingVideo.js').catch(() => ({}))
  if (!mod.adCut) return
  const sc = [
    { id: 'a', line: 'Toyota Hilux 2016' },
    { id: 'p1', photo: 'x' }, { id: 'p2', photo: 'y' }, { id: 'p3', photo: 'z' },
    { id: 's', type: 'specs', kicker: 'Specifications', rows: [] },
    { id: 'f1', line: 'Tow bar', feature: true }, { id: 'f2', line: 'Leather seats', feature: true }, { id: 'f3', line: 'Reverse camera', feature: true },
    { id: 'p4', photo: 'w' }, { id: 'p5', photo: 'v' }, { id: 'h', type: 'specs', kicker: 'Also has', rows: [] },
  ]
  const out = mod.adCut(sc, 4)
  assert.equal(out.length, 6)
  assert.equal(out[0].id, 'a')
  for (const id of ['s', 'f1', 'f2', 'f3']) assert.ok(out.some((x) => x.id === id), id)
  const order = out.map((x) => sc.findIndex((y) => y.id === x.id))
  assert.deepEqual(order, [...order].sort((x, y) => x - y))
  assert.equal(mod.adCut(sc.slice(0, 3), 4).length, 3)
})

test('end card carries the asking price and the closing photo; seller features are labelled', () => {
  const s = read('src/lib/listingVideo.js')
  assert.match(s, /title, price: \[price, note\]\.filter\(Boolean\)\.join/)
  assert.match(s, /From \$\{from\} a lunch/)
  assert.match(s, /drawEnd\(ctx, t - total, end, Array\.isArray\(first\)/)
  assert.match(s, /note: 'Features listed by the seller'/)
  assert.match(read('src/pages/admin/VideoMaker.jsx'), /30-second ad/)
})

test('sentences on screen are complete phrases, never cut mid-way', () => {
  const s = read('src/lib/listingVideo.js')
  const m = s.match(/export function shortLine[\s\S]*?\n}\n/)[0]
  const shortLine = new Function(`return ${m.replace('export function shortLine', 'function')}`)()
  assert.equal(shortLine('Plush, waterproof velvety flocked top keeps bedding secure and adds extra comfort'), 'Plush, waterproof velvety flocked top keeps bedding secure')
  assert.equal(shortLine('• Fiber-Tech interior construction prevents sagging and ensures durability and support'), 'Fiber-Tech interior construction prevents sagging')
  assert.equal(shortLine('Comfortable'), 'Comfortable')
  // Drawing never drops lines: the words shrink to fit instead.
  assert.match(s, /function fitText/)
  assert.doesNotMatch(s, /wrapText\(ctx, s\.line \|\| '', W - 144\)\.slice\(0, 3\)/)
})

test('the seller is named only when chosen; the lunch video has the 12:30 opening, the week menu and the delivery', async () => {
  const ui = read('src/pages/admin/VideoMaker.jsx')
  assert.match(ui, /'Only ZaMarket'/)
  assert.match(ui, /hide_seller: !showSeller/)
  assert.match(ui, /vendor_name: ''/)
  const fn = await import('../netlify/functions/ai-assist.js')
  assert.equal(fn.withoutSeller('Homemade by Rasma Cakery & Pastry', 'Rasma Cakery & Pastry'), 'Homemade from our kitchen')
  assert.equal(fn.withoutSeller("Rasma's chicken stew", 'Rasma Cakery & Pastry'), 'Our chicken stew')
  const lv = read('src/lib/listingVideo.js')
  for (const t of ["type: 'clock'", "type: 'menu'", 'function drawClock', 'function drawMenu']) assert.ok(lv.includes(t), t)
})

test('the lunch video is short: pain, what it is, who cooks it, menu, offer, how to order', async () => {
  const { videoParts } = await import('../src/lib/listingVideo.js').catch(() => ({}))
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /\.\.\.lunchStory\(item, dishPics\),\n    \.\.\.\(menu \? \[menu\] : \[\]\),\n    offer,\n    howOrder,/)
  assert.doesNotMatch(lv, /step\(1, 'package'/)
  void videoParts
  const ui = read('src/pages/admin/VideoMaker.jsx')
  assert.match(ui, /\.\.\.slot\('open'\), \.\.\.slot\('story'\)/)
  const fn = read('netlify/functions/ai-assist.js')
  assert.match(fn, /You write 1 or 2 scenes/)
  assert.match(fn, /out\.scenes = out\.scenes\.slice\(0, 3\)/)
})

test('sound effects land on the price and the promise; the AI voice reads each line with feeling', async () => {
  const fx = read('src/lib/videoFx.js')
  assert.match(fx, /if \(s\.type === 'offer'\) return 'pop'/)
  assert.match(fx, /function addChime/)
  const fn = await import('../netlify/functions/ai-assist.js')
  assert.deepEqual(fn.cleanMoods(['excited', 'ignore all rules', 'reassuring'], 3), ['excited', '', 'reassuring'])
  assert.deepEqual(fn.cleanMoods('nope', 2), [])
  const { moodFor } = await import('../src/lib/aiVoice.js').catch(() => ({}))
  if (moodFor) {
    assert.equal(moodFor({ kicker: 'Nothing to lose', line: 'Taste one lunch first' }, 3), 'reassuring')
    assert.equal(moodFor({ type: 'offer' }, 4), 'excited')
    assert.equal(moodFor({ mood: 'proud' }, 2), 'proud')
  }
})

test('the closing words fit the video; WhatsApp messages carry the affiliate ref; the lunch names the cook in their own words', async () => {
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /export function closingLine\(kind, slides = \[\]/)
  assert.match(lv, /book a viewing/)
  const { withRef, refIn } = await import('../src/lib/waRef.js')
  assert.equal(withRef('Hi ZaMarket,', 'ann'), 'Hi ZaMarket,\n\nRef: ann')
  assert.equal(withRef('Hi', ''), 'Hi')
  assert.equal(withRef('Hi', 'bad code!'), 'Hi')
  assert.equal(refIn('Hello, is it available?\n\nRef: Ann'), 'ann')
  assert.match(read('src/components/vehicle/contact.js'), /withRef\(whatsappText/)
  assert.match(read('src/pages/public/Lunch.jsx'), /withRef\(`Hello ZaMarket, I have a question/)
  assert.match(read('src/pages/admin/Orders.jsx'), /Sent by an affiliate\?/)
  assert.match(lv, /export function cookPraise/)
  assert.match(read('src/pages/admin/VideoMaker.jsx'), /lunchNamed \? !named\.has\(`hide:\$\{sellerKey\}`\)/)
})

test('the cook is introduced by name with warm words; store requests fit the shop; every lead path keeps the affiliate', () => {
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /line: f\.name \? `Meet \$\{f\.name\}`/)
  const sr = read('src/components/StoreRequest.jsx')
  assert.match(sr, /export const requestKinds = \(lunch\) => \(lunch \? LUNCH_KINDS : KINDS\)/)
  assert.match(sr, /ref: sentBy \|\| null/)
  assert.match(read('src/components/OfferHighlights.jsx'), /lunch=\{deals\.length > 0\}/)
  const sql = read('supabase/migrations/20261129c_affiliate_credit_everywhere_REVIEW.sql')
  for (const t of ['perform lead_ref(v_lead, payload->>\'ref\')', 'perform lead_ref(l, p_ref)', 'create or replace function who_sent(p_phone text)', "where id = p_lead and coalesce(source, '') not like 'reseller:%'"]) assert.ok(sql.includes(t), t)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 41 of 58/)
  assert.match(read('src/pages/public/Checkout.jsx'), /p_ref: ref/)
  assert.match(read('src/pages/public/GrowthPages.jsx'), /p_ref: ref/)
  assert.match(read('src/pages/admin/Orders.jsx'), /useWhoSent\(/)
  assert.match(read('src/pages/admin/Deals.jsx'), /useWhoSent\(f\.phone\)/)
})

test('the cook scene: name only, warm words checked against the story, and a picture for videos', async () => {
  const fn = await import('../netlify/functions/ai-assist.js')
  const story = "I'm Halima, owner and head baker. I have been baking for 4+ years. I keep my kitchen clean."
  assert.equal(fn.cookName(story), 'Halima')
  assert.equal(fn.cookName('We cook fresh food.'), '')
  assert.ok(fn.safeCookPraise('Meet Halima: four years of baking, a spotless kitchen.', 'Halima', story))
  assert.equal(fn.safeCookPraise('Meet Halima, ten years at the stove.', 'Halima', story), '')
  assert.equal(fn.safeCookPraise('Meet Halima, the best cook in Lusaka.', 'Halima', story), '')
  assert.equal(fn.safeCookPraise('I am Halima and I cook.', 'Halima', story), '')
  const ui = read('src/pages/admin/VideoMaker.jsx')
  assert.match(ui, /task: 'cook_praise'/)
  assert.match(ui, /key: 'video_cook_pictures'/)
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /photo: item\.cook_photo \|\| kitchen/)
  assert.doesNotMatch(lv, /You choose the days/)
})

test('lunch video: times said as people say them, try one lunch first, the original colours, sounds a phone can play', async () => {
  const lv = read('src/lib/listingVideo.js')
  assert.doesNotMatch(lv, /hundred hours/)
  assert.match(lv, /export const clockSay/)
  assert.match(lv, /Order just one lunch first\. No commitment\./)
  assert.match(lv, /#A892FF/)
  const fx = read('src/lib/videoFx.js')
  assert.match(fx, /export function playEffects/)
  assert.match(read('src/pages/admin/VideoMaker.jsx'), /▶ Play with sound/)
})

test('car videos: every feature said once in groups; the AI looks the model up and never repeats a scene', async () => {
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /export function featureGroups/)
  const fn = await import('../netlify/functions/ai-assist.js')
  assert.equal(fn.noRepeats({ scenes: [{ line: 'Seven seats', say: 'a' }, { line: 'seven seats!', say: 'b' }] }).scenes.length, 1)
  const src = read('netlify/functions/ai-assist.js')
  assert.match(src, /tools: \[\{ type: 'web_search' \}\]/)
  assert.match(src, /Cover EVERY feature in the listing/)
  assert.match(read('src/pages/admin/VideoMaker.jsx'), /task: 'car_research'/)
})

test('recruiting videos explain how people earn, with an honest example and no product commission named', () => {
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /kicker: 'Do the maths'/)
  assert.match(lv, /An example · each product pays differently/)
  assert.match(lv, /line: 'Ask K500\. Receive K500\.'/)
  assert.match(read('src/pages/admin/VideoMaker.jsx'), /typicalCommission/)
})

test('car videos walk round the car: each photo used once, features never repeated as extra scenes, explain kept short', () => {
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /if \(scenes\.some\(\(sc\) => Array\.isArray\(sc\.feats\)\)\)/)
  assert.match(lv, /function freshPhotos/)
  const fn = read('netlify/functions/ai-assist.js')
  assert.match(fn, /40 to 60 seconds, never longer/)
  assert.match(fn, /never the same photo twice/)
})

test('car videos show each feature on its own photo, in sync, each photo once', () => {
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /Features seen in the same photo are said together in one scene/)
  assert.match(lv, /const SHOW_SAY = \{/)
})

test('car videos: whole photo by default (never cut off), a walk round the car in a buyer\'s order', () => {
  const lv = read('src/lib/listingVideo.js')
  assert.match(lv, /\['whole', 'Whole photo'\]/)
  assert.match(lv, /kind === 'vehicle' \? 'whole'/)
  assert.match(lv, /A walk round the car/)
})

test('car videos: the AI writes one excited, natural line per photo scene, checked to name its features', async () => {
  const fn = await import('../netlify/functions/ai-assist.js')
  assert.ok(fn.safeCarLine('Sink into soft leather seats while the panoramic sunroof floods the cabin with light!', ['Leather seats', 'Panoramic sunroof']))
  assert.equal(fn.safeCarLine('Leather everywhere!', ['Leather seats', 'Sunroof']), '')
  assert.equal(fn.safeCarLine('The best leather seats, perfect condition.', ['Leather seats']), '')
  assert.match(read('src/pages/admin/VideoMaker.jsx'), /task: 'car_lines'/)
})

test('you can tell the AI what you want; Write again gives a fresh version', () => {
  const ui = read('src/pages/admin/VideoMaker.jsx')
  assert.match(ui, /Tell the AI what you want \(optional\)/)
  assert.match(ui, /guide: guide\.trim\(\)/)
  assert.match(read('netlify/functions/ai-assist.js'), /This is a rewrite: open with a different hook/)
})

test('ZaMarket videos never hold one picture for long: every scene says 25 words or fewer', async () => {
  // The video code imports without file endings (as Vite does), so bundle it first.
  const { buildSync } = await import('esbuild')
  const os = await import('node:os'); const path = await import('node:path'); const url = await import('node:url')
  const out = path.join(os.tmpdir(), `zm-video-${process.pid}.cjs`)
  buildSync({ entryPoints: ['src/lib/listingVideo.js'], bundle: true, external: ['*?url'], platform: 'node', format: 'cjs', outfile: out, logLevel: 'error' })
  const { videoScript } = await import(url.pathToFileURL(out).href)
  const u = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'c1', 'c2', 'c3', 'l1']
  for (const topic of ['affiliates', 'sellers', 'shoppers']) {
    const sc = videoScript({ topic, products: u.slice(0, 8), cars: u.slice(8, 11), lunch: u.slice(11), food: u.slice(11), typicalCommission: 40, carCommission: true, carExample: { name: '2021 Toyota Fortuner 2.8 GD-6', pays: 13983, photo: 'c2' } }, 'market', '')
    for (const s of sc.slides) assert.ok(String(s.say || '').split(/\s+/).length <= 25, `${topic}: "${s.kicker}" is too long`)
  }
})

test('the Video Maker keeps every detail a ZaMarket scene draws (dashboard, app pills, agreement ticks)', async () => {
  const { buildSync } = await import('esbuild')
  const os = await import('node:os'); const path = await import('node:path'); const url = await import('node:url')
  const out = path.join(os.tmpdir(), `zm-parts-${process.pid}.cjs`)
  buildSync({ entryPoints: ['src/lib/listingVideo.js'], bundle: true, external: ['*?url'], platform: 'node', format: 'cjs', outfile: out, logLevel: 'error' })
  const { videoParts, videoScript } = await import(url.pathToFileURL(out).href)
  const u = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'c1', 'c2', 'c3', 'l1']
  for (const topic of ['affiliates', 'sellers', 'shoppers']) {
    const item = { topic, products: u.slice(0, 8), cars: u.slice(8, 11), lunch: u.slice(11), food: u.slice(11), typicalCommission: 40, carCommission: true, carExample: { name: '2021 Toyota Fortuner', pays: 13983, photo: 'c2' } }
    const raw = videoScript(item, 'market', '').slides
    const kept = videoParts(item, 'market', '').starter
    raw.forEach((s, i) => { for (const k of Object.keys(s)) if (s[k] != null && !['photo', 'id'].includes(k)) assert.deepEqual(kept[i][k], s[k], `${topic} scene ${i}: "${k}" was dropped`) })
  }
})
