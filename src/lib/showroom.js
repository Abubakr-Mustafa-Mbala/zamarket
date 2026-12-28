import { MARK_CREAM, MARK_VIOLET, MARK_BOX } from './posterKit.js'
import { liftProduct } from './cutOut.js'
import { ROW_ICONS, drawIcon, iconFor } from './carIcons.js'

// "Showroom", for cars: the car waits in the dark, the lights come on, you
// walk round it, get in, and come out at the back. The room is drawn; the car
// is always its own photo, lifted out of the yard. Every scene is one slide of
// type 'room', so voice, pace, nasheed and editing work as for any other video.
const W = 1080
const H = 1920
const INK = '#0E1013'
const VIOLET = '#7C5CFF'
const FAMILY = '"ZaMarket Poster", "Plus Jakarta Sans", "Segoe UI", sans-serif'
const font = (w, s) => `${w} ${s}px ${FAMILY}`
const OUTSIDE = ['dark', 'front', 'side', 'rear']
export const isRoom = (slides) => Array.isArray(slides) && slides.some((s) => s?.type === 'room')

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
const part = (t, a, d) => clamp((t - a) / d)
const out = (x) => 1 - (1 - x) ** 4
const io = (x) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2)
const soft = (x) => x * x * (3 - 2 * x)
const back = (x) => 1 + 2.4 * (x - 1) ** 3 + 1.4 * (x - 1) ** 2
const mix = (a, b, k) => a + (b - a) * k
const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c }
const pen = (c) => c.getContext('2d', { willReadFrequently: true })

// ---- the scenes, from the listing ------------------------------------------
const NUMBERS = { 2: 'Two', 4: 'Four', 5: 'Five', 6: 'Six', 7: 'Seven', 8: 'Eight', 9: 'Nine' }
const LABEL = { dashboard: 'The dashboard.', interior_front: 'Take a seat.', seats: 'The seats.', interior_rear: 'The back seats.', boot: 'The boot.', wheel: 'The wheels.', engine: 'The engine.' }
const INSIDE = ['dashboard', 'interior_front', 'seats', 'interior_rear', 'boot', 'wheel', 'engine']
const stop = (x) => `${String(x).trim().replace(/[.!]+$/, '')}.`.replace(/^./, (c) => c.toUpperCase())

// The details as a small table: [name, value], the ones buyers ask first.
export function roomFacts(v = {}) {
  const text = (x) => String(x ?? '').replace(/\s+/g, ' ').trim(); const seats = Number(text(v.seats).replace(/\D/g, '')); const km = Number(text(v.mileage_km).replace(/\D/g, ''))
  const engine = text(v.engine).replace(/\b(Turbo|Petrol|Diesel|Hybrid)\b/g, (x) => x.toLowerCase()); const fuel = text(v.fuel); const inEngine = !!fuel && new RegExp(fuel, 'i').test(engine)
  const rows = [['Mileage', km ? `${km.toLocaleString('en-US')} km` : ''], ['Gearbox', text(v.transmission)], ['Engine', engine], ['Drive', text(v.drive)], ['Fuel', inEngine ? '' : fuel], ['Seats', seats ? String(seats) : ''], ['Colour', text(v.colour)], ['Body', text(v.body)]].filter(([, x]) => x)
  const many = Math.min(6, rows.length - (rows.length % 2))
  const drive = { AWD: 'all-wheel drive', '4x4': 'four by four', '2WD': 'two-wheel drive' }[text(v.drive)] || text(v.drive)
  const motor = [engine.replace(/(\d\.\d)L\b/g, '$1 litre'), inEngine ? '' : fuel.toLowerCase()].filter(Boolean).join(' ')
  const say = [text(v.transmission), drive, motor ? `with a ${motor}${/engine/i.test(motor) ? '' : ' engine'}` : '', seats ? `and ${(NUMBERS[seats] || String(seats)).toLowerCase()} seats` : ''].filter(Boolean).join(', ')
  return { km: rows[0]?.[0] === 'Mileage' ? rows[0][1] : '', rows: rows.length > 1 ? rows.slice(0, many) : [], say: say ? stop(say) : '', papers: v.papers ? stop(v.papers) : '' }
}
const DETAILS = 'The details'
const NAMED = /^(Apple|Android|Bluetooth|Meridian|Bose|Harman|ISOFIX|Isofix|Mercedes|AMG|COMAND|LED|USB)\b/
const listOf = (xs) => { const l = xs.map((x) => (NAMED.test(x) ? x : x.replace(/\b[A-Z][a-z]+\b/g, (w) => w.toLowerCase()))); return l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l.at(-1)}` }

// The tour names a feature over a photo only when that kind of photo can show
// it: a gear selector is never named over a seat. Things nobody can see in a
// photo (navigation, a sound system, sensors that beep) go in the list instead.
const CABIN = ['dashboard', 'interior_front', 'close_up', 'detail']
const PLACES = [
  [/navig|bluetooth|sound|speaker|audio|stereo|meridian|\bbose\b|harman|abs\b|airbag|traction|stability|assist|isofix|central lock|alarm|immobili|keyless entry|parking sensor|blind spot|lane|rain sens|auto(matic)? (light|head|wip)|cruise|hill|service|spare key/i, []],
  [/third[- ]row|3rd[- ]row|(7|seven|8|eight)[- ]seat/i, ['interior_rear', 'boot']],
  [/rear seat|back seat/i, ['interior_rear']],
  [/gear|selector|shifter|paddle|transmission/i, CABIN],
  [/steering|start|touch ?screen|\bscreen\b|display|infotainment|climate|air ?con|instrument|cluster|gauge|dial|head[- ]?up/i, CABIN],
  [/camera/i, CABIN],
  [/\busb\b|charg|cup ?holder|arm ?rest|console/i, [...CABIN, 'interior_rear']],
  [/seat|leather|upholster/i, ['seats', 'interior_front', 'interior_rear']],
  [/sun ?roof|panoramic|glass roof|moon ?roof/i, ['interior_front', 'interior_rear', 'dashboard', 'close_up', 'detail', 'exterior_front', 'exterior_side', 'exterior_rear']],
  [/wheel|rim|tyre/i, ['wheel', 'exterior_side', 'exterior_front', 'close_up', 'detail']],
  [/head ?light|\bdrl\b|daytime|fog/i, ['exterior_front', 'close_up', 'detail']],
  [/tail ?light|tow|tail ?gate|power boot/i, ['exterior_rear', 'boot', 'close_up', 'detail']],
  [/boot|luggage|load/i, ['boot', 'exterior_rear']],
  [/engine|turbo/i, ['engine']],
  [/roof rail|side step|running board|mirror/i, ['exterior_front', 'exterior_side', 'exterior_rear', 'close_up', 'detail']],
]
export function belongs(feature, kind) { const rule = PLACES.find(([re]) => re.test(feature)); return rule ? rule[1].includes(kind) : ['close_up', 'detail'].includes(kind) }
// What a feature does for the driver, in a few plain words that are true of it
// on any car. Nothing is said about this car's condition.
const MEANS = [
  [/push|start[- /]?stop|start button|keyless start/i, 'Press the button and it starts. No key to turn.'],
  [/steering/i, 'Change the volume or the song without letting go of the wheel.'],
  [/paddle/i, 'Change gear with your fingertips.'],
  [/gear|selector/i, 'Turn it or move it to drive, reverse or park.'],
  [/360|surround/i, 'See all round the car when you park.'],
  [/camera/i, 'See what is behind you when you reverse.'],
  [/touch ?screen|\bscreen\b|display|infotainment/i, 'Music, calls and settings, all in one place.'],
  [/climate|air ?con/i, 'Set the temperature you want and it keeps it there.'],
  [/heated/i, 'Warm seats on cold mornings.'],
  [/leather/i, 'Comfortable, and easy to wipe clean.'],
  [/third[- ]row|3rd[- ]row|(7|seven)[- ]seat/i, 'Extra seats for the family, and they fold away.'],
  [/rear seat|back seat/i, 'Room for the family in the back.'],
  [/panoramic|sun ?roof|glass roof|moon ?roof/i, 'A bright cabin, with the sky above you.'],
  [/\busb\b|charg/i, 'Keep every phone charged on the road.'],
  [/alloy|wheel|rim/i, 'Lighter than steel wheels.'],
  [/led|xenon|head ?light/i, 'A clear, bright view of the road at night.'],
  [/tow/i, 'Ready to pull a trailer.'],
  [/power(ed)? (tail ?gate|boot)|electric (tail ?gate|boot)/i, 'Opens and closes by itself.'],
  [/roof rail/i, 'Carry more on the roof.'],
  [/engine/i, ''],
]
export const meaning = (feature) => MEANS.find(([re]) => re.test(feature))?.[1] || ''

// match: the photo check (which photo shows the front, the side, the seats…).
// Some things nobody misses: a glass roof, the seats, the wheels, the big
// screen. They are shown whole, with their name. The ring is only for what a
// buyer could look past: a start button, the controls on the steering wheel.
const PLAIN_TO_SEE = /panoramic|sun ?roof|glass roof|\broof\b|seats?\b|leather|wheels?$|\brims?\b|touch ?screen|\bscreen\b|display|infotainment|headlight|\blights?\b|\blamps?\b|tailgate|\bboot\b|canopy|bull bar|nudge|side steps|tow bar|spoiler|trim|interior|dashboard|spare (wheel|tyre)/i
export const wantsRing = (s) => !!s?.spot && (typeof s.ring === 'boolean' ? s.ring : /steering|heated|button|control|memory|switch/i.test(s.line || '') || !PLAIN_TO_SEE.test(String(s.line || '').replace(/[.]$/, '')))
const TOUR = ['exterior_front', 'exterior_side', 'wheel', 'close_up', 'detail', 'dashboard', 'interior_front', 'seats', 'interior_rear', 'boot', 'engine', 'exterior_rear']
const VIEWS = { exterior_front: 'Front', exterior_side: 'Side', exterior_rear: 'Back', wheel: 'Wheels', interior_front: 'Inside', dashboard: 'Dashboard', seats: 'Seats', interior_rear: 'Back seats', boot: 'Boot', engine: 'Engine' }
const SEEN_AT = { exterior_front: 'front', exterior_side: 'side', exterior_rear: 'rear' }
export function roomScenes({ v, title, price, images, match, extra = [], listed = [], weight = () => 2.5, tour = false, id, most = 7 }) {
  const pics = (images || []).filter(Boolean)
  const kinds = new Map((match?.photos || []).map((x) => [x.index, x.kind]))
  const of = (k) => pics.map((_, i) => i).filter((i) => kinds.get(i) === k)
  const cover = Number.isInteger(match?.cover) && /exterior_front/.test(kinds.get(match.cover) || '') ? match.cover : of('exterior_front')[0] ?? 0
  const side = of('exterior_side')[0]; const rear = of('exterior_rear')[0]
  const facts = roomFacts(v); const short = [v?.year, v?.model].filter(Boolean).join(' '); const long = [v?.year, v?.make, v?.model].filter(Boolean).join(' '); const name = stop((long.length <= 22 ? long : short) || title)
  const where = v?.location ? `Virtual showroom. The car is in ${v.location}.` : 'Virtual showroom.'
  const scene = (shot, photo, lines, say = '', more = {}) => ({ id: id(), type: 'room', shot, kicker: '', line: (Array.isArray(lines) ? lines : [lines]).filter(Boolean).join('\n'), sub: '', say, photo: pics[photo] || null, ...more })
  const lamps = match?.lamps?.length && match.cover === cover ? { lamps: match.lamps } : {}
  // One thing under two names is said once: "Sunroof" and "Panoramic sunroof", "Push start" and "Push-button start".
  const plain = (x) => x.toLowerCase().replace(/push[- ](button[- ])?start|start[- /]stop button/, 'push start').replace(/panoramic (glass )?(sun ?)?roof|glass roof|sun ?roof/, 'glass roof').replace(/^(front and rear|front|rear) (?=parking)/, '')
  const same = (a, b) => { const [x, y] = [plain(a), plain(b)]; return x.includes(y) || y.includes(x) }
  listed = listed.reduce((l, f) => { const i = l.findIndex((x) => same(x, f)); if (i < 0) return [...l, f]; return f.length > l[i].length ? l.map((x, n) => (n === i ? f : x)) : l }, [])

  // Every feature a photo really shows, once, the ones buyers care about most first.
  const seen = []
  for (const f of [...(match?.features || []).filter((x) => x.sure === 'yes'), ...extra]) if (Number.isInteger(f.photo) && pics[f.photo] && f.feature && !seen.some((x) => same(x.feature, f.feature))) seen.push(f)
  // Moving in on a part is kept for close photos; over a whole cabin a small mistake would land on a seat.
  const near = (f) => (/^interior|seats/.test(kinds.get(f.photo) || '') ? { ...f, spot: null } : f)
  const best = seen.filter((f) => !match || belongs(f.feature, kinds.get(f.photo))).map(near).map((f, n) => ({ ...f, n, rank: weight(f.feature) })).sort((a, b) => a.rank - b.rank || a.n - b.n).slice(0, most)
  // The walk: outside first, then inside; photo by photo, the best photo first.
  const walk = (list) => { const order = [...new Set(list.map((f) => f.photo))]; return order.flatMap((i) => list.filter((f) => f.photo === i)) }
  const outside = walk(best.filter((f) => SEEN_AT[kinds.get(f.photo)])); const within = walk(best.filter((f) => !SEEN_AT[kinds.get(f.photo)]))
  let first = true; const close = (f) => { const shot = SEEN_AT[kinds.get(f.photo)] || 'inside'; const inside = shot === 'inside' && /interior|dashboard|seats/.test(kinds.get(f.photo) || ''); const say = `${inside && first ? 'Inside: ' : ''}${inside && first ? listOf([f.feature]) : f.feature}`; if (inside) first = false; return scene(shot, f.photo, stop(f.feature), stop(say), { ticks: true, spot: f.spot || null, feature: true, checked: true, feats: [f.feature] }) }

  // The tour: you walk round the car in the room, get in, and look at each
  // photo, whole and just as it was taken. It stays long enough to see it, its
  // name comes up, and in one sentence what it is good for. Nothing is pointed
  // at, so nothing can be pointed at wrongly.
  if (tour) {
    const order = TOUR.flatMap((k) => (k === 'exterior_rear' ? [] : of(k))).concat(pics.map((_, i) => i).filter((i) => !TOUR.includes(kinds.get(i)) && kinds.get(i) !== 'document')).filter((i) => i !== cover)
    const backs = of('exterior_rear'); const told = []; let inRoom = 0; let turn = 1
    const right = seen.filter((f) => belongs(f.feature, kinds.get(f.photo))).map((f) => ({ ...f, rank: weight(f.feature) })).sort((x, y) => x.rank - y.rank)
    const featsOn = (i) => right.filter((f) => f.photo === i)
    // The outside is only ever seen in the room; twelve photos at most, the ones with something to name first to stay.
    const all = (match ? [...order, ...backs.slice(1)] : pics.map((_, i) => i).filter((i) => i !== cover)).filter((i) => !SEEN_AT[kinds.get(i)] || (inRoom += 1) <= 4)
    const keep = new Set([...all].map((i, n) => ({ i, n, has: featsOn(i).length ? 0 : 1 })).sort((x, y) => x.has - y.has || x.n - y.n).slice(0, 12).map((x) => x.i))
    const stops = all.filter((i) => keep.has(i)).map((i) => {
      const k = kinds.get(i); const shot = SEEN_AT[k]; const on = featsOn(i).filter((f) => !told.some((x) => same(x.feature, f.feature))).slice(0, 2); told.push(...on)
      const names = on.map((f) => f.feature); const why = names.map(meaning); turn = -turn
      const say = names.length ? names.map((x, n) => [stop(x), why[n]].filter(Boolean).join(' ')).join(' ') : VIEWS[k] && !shot ? stop(VIEWS[k]) : ''
      const more = { ticks: names.length > 0, turn, sub: names.length === 1 ? why[0] : '' }
      return shot ? scene(shot, i, names.map(stop), say, { ...more, whole: true }) : scene('inside', i, names.length ? names.map(stop) : VIEWS[k] ? stop(VIEWS[k]) : '', say, { ...more, look: true })
    })
    // What no photo shows is said together, the ones buyers ask about most, ten at most.
    const known = [...listed, ...seen.map((f) => f.feature).filter((f) => !listed.some((x) => same(x, f)))]
    const rest = known.filter((f) => !/[()]/.test(f) && !told.some((x) => same(x.feature, f))).map((f, n) => ({ f, n, rank: weight(f) })).sort((x, y) => x.rank - y.rank || x.n - y.n).map((x) => x.f).slice(0, 10); const per = Math.ceil(rest.length / Math.ceil(rest.length / 5) || 1); const lists = []
    for (let n = 0; n < rest.length; n += per) { const five = rest.slice(n, n + per); lists.push(scene('list', of('dashboard')[0] ?? order.at(-1) ?? cover, five.map(stop), `${n ? 'And' : 'It also has'} ${listOf(five)}.`, { ticks: true, kicker: 'Also has' })) }
    const lastLines = [facts.papers, price ? stop(price) : ''].filter(Boolean)
    return [
      scene('dark', cover, [name, facts.km && stop(facts.km)], stop([stop(title).slice(0, -1), facts.km.replace(' km', ' kilometres')].filter(Boolean).join('. ')), { note: where, ...lamps }),
      ...(facts.rows.length ? [scene('front', cover, DETAILS, facts.say, { rows: facts.rows, ...lamps })] : []),
      ...stops, ...lists,
      ...(backs.length ? [scene('rear', backs[0], lastLines, [facts.papers, price ? `${price.replace(/^K\s?/, '')} kwacha.` : ''].filter(Boolean).join(' '), { ticks: true })] : []),
    ]
  }

  const list = [
    // It opens on the car itself: what it is and how far it has gone, then the details, then what it has.
    scene('dark', cover, [name, facts.km && stop(facts.km)], stop(`This is the ${stop(title).slice(0, -1)}${facts.km ? `, with ${facts.km.replace(' km', ' kilometres')} on the clock` : ''}`), { note: where, ...lamps }),
    scene('front', cover, facts.rows.length ? DETAILS : stop(title), facts.say, { ...(facts.rows.length ? { rows: facts.rows } : {}), ...lamps }),
  ]
  const sideOn = outside.some((f) => f.photo === side)
  if (side !== undefined && !sideOn) list.push(scene('side', side, 'Have a look\naround it.', 'Have a look around it.'))
  list.push(...outside.filter((f) => f.photo !== rear).map(close), ...within.map(close))
  // With few features found, the rooms themselves are still shown.
  const used = new Set(within.map((f) => f.photo)); const rooms = match ? INSIDE.map((k) => ({ i: of(k)[0], k })).filter((x) => x.i !== undefined && !used.has(x.i)) : pics.map((_, i) => ({ i, k: '' })).filter((x) => x.i !== cover)
  for (const x of rooms.slice(0, Math.max(0, 3 - used.size))) list.push(scene('inside', x.i, LABEL[x.k] || '', ''))
  // Everything else the seller lists, together, over a photo that claims nothing.
  const rest = listed.filter((f) => !/[()]/.test(f) && !best.some((x) => same(x.feature, f)))
  const back = rooms[0]?.i ?? within[0]?.photo ?? side ?? cover
  const all = rest.slice(0, 15); const per = Math.ceil(all.length / Math.ceil(all.length / 5) || 1)
  for (let n = 0; n < all.length; n += per) { const five = all.slice(n, n + per); list.push(scene('list', back, five.map(stop), `${n ? 'And' : 'It also has'} ${listOf(five)}.`, { ticks: true, kicker: 'Also has' })) }
  list.push(...outside.filter((f) => f.photo === rear).map(close))
  const last = [facts.papers, price ? stop(price) : ''].filter(Boolean)
  if (rear !== undefined) list.push(scene('rear', rear, last, [facts.papers, price ? `${price.replace(/^K\s?/, '')} kwacha.` : ''].filter(Boolean).join(' '), { ticks: true }))
  return list
}
// The short cut: the walk stays whole, with fewer stops inside.
export function roomCut(slides, room) {
  let spare = slides.length - room
  const keep = [...slides]; const extra = [(x) => x.shot === 'photo' && !x.line, (x) => x.look && !x.ticks, (x) => (x.shot === 'inside' && x.spot === undefined) || x.shot === 'photo', (x) => x.shot === 'list', (x) => x.spot !== undefined]
  // first the plain stops, then the lists past the first, then the features buyers care about least
  for (const kind of extra) for (let i = keep.length - 1; i >= 0 && spare > 0; i -= 1) if (kind(keep[i]) && keep.filter(kind).length > (kind === extra[4] ? 3 : kind === extra[3] ? 1 : 0) && keep.filter((x) => /inside|photo/.test(x.shot)).length > (/inside|photo/.test(keep[i].shot) ? 1 : 0)) { keep.splice(i, 1); spare -= 1 }
  return keep
}

// ---- getting a car ready for the room --------------------------------------
// The line where the car touches the floor: tyre to tyre, under the body.
export function groundLine(bottoms) {
  const pts = []; bottoms.forEach((y, x) => { if (y >= 0) pts.push([x, y]) })
  const hull = []
  for (const p of pts) {
    while (hull.length > 1) { const [a, b] = [hull[hull.length - 2], hull[hull.length - 1]]; if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) >= 0) hull.pop(); else break }
    hull.push(p)
  }
  if (!hull.length) return bottoms.map(() => 0)
  let k = 0
  const line = bottoms.map((_, x) => {
    while (k < hull.length - 2 && x > hull[k + 1][0]) k += 1
    const a = hull[k]; const b = hull[Math.min(k + 1, hull.length - 1)]
    return b[0] === a[0] ? a[1] : a[1] + (b[1] - a[1]) * clamp((x - a[0]) / (b[0] - a[0]))
  })
  const r = Math.max(2, Math.round(bottoms.length / 60)); const sums = [0]; for (const y of line) sums.push(sums[sums.length - 1] + y)
  return line.map((_, x) => { const a = Math.max(0, x - r); const b = Math.min(line.length, x + r + 1); return (sums[b] - sums[a]) / (b - a) })
}
// Groups of neighbouring pixels, as { n, x0, y0, x1, y1, px }.
export function blobs(on, w, h, least = 20) {
  const seen = new Uint8Array(w * h); const list = []; const stack = []
  for (let s = 0; s < on.length; s += 1) {
    if (!on[s] || seen[s]) continue
    const b = { n: 0, x0: w, y0: h, x1: 0, y1: 0, px: [] }; stack.push(s); seen[s] = 1
    while (stack.length) {
      const p = stack.pop(); const x = p % w; const y = (p - x) / w; b.n += 1; b.px.push(p)
      if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y
      for (const [q, ok] of [[p - 1, x > 0], [p + 1, x < w - 1], [p - w, y > 0], [p + w, y < h - 1]]) if (ok && on[q] && !seen[q]) { seen[q] = 1; stack.push(q) }
    }
    if (b.n >= least) list.push(b)
  }
  return list
}
function platePaint(x, cx, cy, pw, ph) {
  x.fillStyle = '#15181D'; x.beginPath(); x.roundRect(cx - pw / 2, cy - ph / 2, pw, ph, ph * 0.1); x.fill(); x.strokeStyle = 'rgba(255,255,255,.35)'; x.lineWidth = Math.max(1, ph * 0.03); x.stroke()
  let size = ph * 0.5; x.font = font(800, size); const tw = x.measureText('ZaMarket').width; if (tw > pw * 0.86) size *= pw * 0.86 / tw
  x.font = font(800, size); x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillStyle = '#fff'; x.fillText('ZaMarket', cx, cy + size * 0.04)
}
// A dealer's yellow plate sends buyers past ZaMarket: it is covered, as car
// yards do, with a plain ZaMarket plate at the same angle.
// A plate is yellow AND has dark writing on it, so a yellow light or a strip
// of reflective tape is never taken for one. Every plate in the photo is found.
export function platesIn(d, w, h) {
  // bright plates first, then dull ones in shade or evening light, which must look more like a plate
  const found = platesOf(d, w, h, false)
  for (const b of platesOf(d, w, h, true)) {
    const i = found.findIndex((a) => Math.abs(a.x - b.x) < (a.w + b.w) / 2 && Math.abs(a.y - b.y) < (a.h + b.h) / 2)
    if (i < 0) found.push(b); else { const k = (b.w * b.h) / (found[i].w * found[i].h); if (k > 1.15 && k < 4) found[i] = b }
  }
  return found.sort((a, z) => z.w * z.h - a.w * a.h)
}
function platesOf(d, w, h, dull) {
  const lum = (p) => (d[p * 4] + d[p * 4 + 1] + d[p * 4 + 2]) / 3; const found = []
  const on = new Uint8Array(w * h); for (let p = 0; p < on.length; p += 1) {
    const r = d[p * 4]; const g = d[p * 4 + 1]; const b = d[p * 4 + 2]; if (d[p * 4 + 3] <= 200 || r <= g) continue
    on[p] = (dull ? r > 72 && r < 215 && b < g * 0.77 && r - b > 28 && r - g < g * 0.42 : r > 105 && g > 74 && b < g * 0.55 && r - g < 84) ? 1 : 0
  }
  for (const b of blobs(on, w, h, Math.max(60, w * h * 0.00022))) {
    const bw = b.x1 - b.x0 + 1; const bh = b.y1 - b.y0 + 1
    if (bw < 12 || bh < 10 || bw / bh < 0.36 || bw > w * 0.45 || (b.y0 + b.y1) / 2 < h * 0.2) continue
    const lo = new Int32Array(bw).fill(h); const hi = new Int32Array(bw).fill(-1); for (const p of b.px) { const x = p % w - b.x0; const y = (p - (p % w)) / w; if (y < lo[x]) lo[x] = y; if (y > hi[x]) hi[x] = y }
    const tall = Array.from(lo, (v, x) => hi[x] - v + 1).filter((v) => v > 0).sort((a, z) => a - z); const ph = tall[Math.floor(tall.length * 0.7)]
    if (ph < 9 || bw / ph > (ph < 20 || dull ? 3.2 : 5.6)) continue
    // its slope, from the columns that show the full height of the plate
    let n = 0; let mx = 0; let my = 0; const mid = []; for (let x = 0; x < bw; x += 1) if (hi[x] - lo[x] + 1 > ph * 0.8) { const y = (hi[x] + lo[x]) / 2; mid.push([x, y]); n += 1; mx += x; my += y }
    if (n < bw * (dull ? 0.55 : 0.4)) continue
    mx /= n; my /= n; let xx = 0; let xy = 0; for (const [x, y] of mid) { xx += (x - mx) ** 2; xy += (x - mx) * (y - my) }
    const slope = clamp(xy / (xx || 1), -1, 1); if (dull && Math.abs(slope) > 0.95) continue
    if (bw < ph * 0.9 && Math.abs(slope) < 0.15) continue // upright and narrow: a sign on a post
    const cx = (bw - 1) / 2; const cy = my + slope * (cx - mx)
    const inside = []; let yellow = 0; for (let x = Math.ceil(bw * 0.1); x < bw * 0.9; x += 1) for (let y = Math.ceil(cy + slope * (x - cx) - ph * 0.36); y <= cy + slope * (x - cx) + ph * 0.36; y += 1) { if (y < 0 || y >= h) continue; const p = y * w + x + b.x0; inside.push(lum(p)); yellow += on[p] }
    if (!inside.length) continue
    const sorted = [...inside].sort((a, z) => a - z); const paper = sorted[Math.floor(sorted.length * 0.75)]; const ink = inside.filter((v) => v < paper * 0.72).length / inside.length; const full = yellow / inside.length
    if (ink < (dull ? 0.1 : 0.085) || ink > 0.55 || full < (dull ? (bw * ph < 500 ? 0.88 : 0.74) : 0.35)) continue
    // a light inside a red tail lamp is not a plate
    let red = 0; let ring = 0; const m = Math.max(3, Math.round(ph * 0.25)); for (let y = Math.max(0, b.y0 - m); y <= Math.min(h - 1, b.y1 + m); y += 1) for (let x = Math.max(0, b.x0 - m); x <= Math.min(w - 1, b.x1 + m); x += 1) { const p = y * w + x; if (on[p]) continue; ring += 1; if (d[p * 4] > 90 && d[p * 4] > d[p * 4 + 1] * 1.75) red += 1 }
    if (red > ring * 0.18) continue
    found.push({ x: b.x0 + cx, y: cy, w: bw, h: ph, slope, ink, full, dull })
  }
  return found
}
function findPlates(c) {
  const k = Math.min(1, 1000 / c.width); const w = Math.round(c.width * k); const h = Math.round(c.height * k)
  const s = canvas(w, h); pen(s).imageSmoothingQuality = 'high'; pen(s).drawImage(c, 0, 0, w, h)
  return platesIn(pen(s).getImageData(0, 0, w, h).data, w, h).map((b) => ({ ...b, x: b.x / k, y: b.y / k, w: b.w / k, h: b.h / k }))
}
// Leaned, not turned: the sides of a plate stay upright when a car is seen from an angle.
function paintPlate(c, b) {
  const x = pen(c); x.save(); x.transform(1, b.slope, 0, 1, b.x, b.y); x.globalCompositeOperation = 'source-atop'; const m = Math.max(2, b.h * 0.07); platePaint(x, 0, 0, b.w + m * 1.6, b.h + m * 2.4); x.restore()
}
// "SALE" and another seller's phone number written on the back window: a row
// of white digits packed close together. A badge (RANGE ROVER) has its letters
// spread out, and stays.
export function letterRow(list) {
  const tall = (b) => b.y1 - b.y0 + 1; let best = []; let ink = 0
  for (const a of list) {
    const same = list.filter((b) => Math.abs((a.y0 + a.y1) - (b.y0 + b.y1)) < tall(a) * 0.7 && tall(b) > tall(a) * 0.7 && tall(b) < tall(a) * 1.4).sort((p, q) => p.x0 - q.x0)
    let run = []
    for (const b of [...same, null]) {
      if (b && run.length && b.x0 - run.at(-1).x1 <= tall(a) * 0.42 + 1) { run.push(b); continue }
      // at least seven digits (touching ones counted by their width); of several such rows, the boldest
      const digits = run.reduce((n, q) => n + Math.max(1, Math.round((q.x1 - q.x0 + 1) / (tall(a) * 0.62))), 0); const n = run.reduce((t, q) => t + q.n, 0)
      if (run.length >= 3 && digits >= 7 && digits <= 15 && n > ink) { best = run; ink = n }
      run = b ? [b] : []
    }
  }
  if (!best.length) return []
  const x0 = Math.min(...best.map((b) => b.x0)); const x1 = Math.max(...best.map((b) => b.x1)); const y0 = Math.min(...best.map((b) => b.y0)); const y1 = Math.max(...best.map((b) => b.y1)); const t = y1 - y0 + 1
  return list.filter((b) => best.includes(b) || (tall(b) > t * 0.55 && tall(b) < t * 1.9 && b.x1 > x0 - t && b.x0 < x1 + t && b.y1 > y0 - t * 0.9 && b.y0 < y1 + t * 0.9))
}
// Looks in the part of the photo above a plate, where a back window is.
function wipeSign(c, plate) {
  const X0 = Math.max(0, Math.round(plate.x - plate.w * 2)); const X1 = Math.min(c.width, Math.round(plate.x + plate.w * 2)); const Y0 = Math.max(0, Math.round(plate.y - plate.w * 2.1)); const Y1 = Math.round(plate.y - plate.h * 0.8)
  const W0 = X1 - X0; const H0 = Y1 - Y0; if (W0 < 60 || H0 < 40) return false
  const k = Math.min(1, 900 / W0); const w = Math.round(W0 * k); const h = Math.round(H0 * k); const s = canvas(w, h); pen(s).imageSmoothingQuality = 'high'; pen(s).drawImage(c, X0, Y0, W0, H0, 0, 0, w, h); const d = pen(s).getImageData(0, 0, w, h).data
  const lum = (p) => (d[p * 4] + d[p * 4 + 1] + d[p * 4 + 2]) / 3; const on = new Uint8Array(w * h); const pw = plate.w * k
  // brighter than what stands round it: white paint on glass, light or dark
  const sum = new Float64Array((w + 1) * (h + 1)); for (let y = 0; y < h; y += 1) for (let x = 0, n = 0; x < w; x += 1) { n += lum(y * w + x); sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + n }
  const r = Math.max(6, Math.round(pw * 0.16)); const sat = (p) => Math.max(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]) - Math.min(d[p * 4], d[p * 4 + 1], d[p * 4 + 2])
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const p = y * w + x; if (d[p * 4 + 3] < 250 || lum(p) < 112 || sat(p) > 70) continue
    const a = Math.max(0, x - r); const b = Math.min(w, x + r + 1); const e = Math.max(0, y - r); const f = Math.min(h, y + r + 1); const mean = (sum[f * (w + 1) + b] - sum[e * (w + 1) + b] - sum[f * (w + 1) + a] + sum[e * (w + 1) + a]) / ((b - a) * (f - e))
    if (lum(p) > mean + 30) on[p] = 1
  }
  const small = blobs(on, w, h, 6).filter((b) => b.y1 - b.y0 + 1 >= pw * 0.05 && b.y1 - b.y0 + 1 < pw * 0.42 && b.x1 - b.x0 + 1 < pw * 0.9 && b.n > (b.x1 - b.x0 + 1) * (b.y1 - b.y0 + 1) * 0.2); const row = letterRow(small); if (!row.length) return false
  // Only the letters go, filled from the clean glass nearest to them.
  const edge = Math.max(3, Math.round(pw * 0.03)); const x0 = Math.max(2, Math.min(...row.map((b) => b.x0)) - edge * 2); const x1 = Math.min(w - 3, Math.max(...row.map((b) => b.x1)) + edge * 2); const y0 = Math.max(2, Math.min(...row.map((b) => b.y0)) - edge * 2); const y1 = Math.min(h - 3, Math.max(...row.map((b) => b.y1)) + edge * 2)
  const glass = []; for (let y = y0; y <= y1; y += 2) for (let x = x0; x <= x1; x += 2) glass.push(lum(y * w + x)); glass.sort((a, b) => a - b); const limit = glass[Math.floor(glass.length * 0.4)] + 26
  // the letters themselves, a little wider so no pale edge is left behind
  let off = new Uint8Array(w * h); for (const b of row) for (const p of b.px) off[p] = 1
  for (let n = 0; n < edge; n += 1) { const g = Uint8Array.from(off); for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x += 1) { const p = y * w + x; if (off[p]) { g[p - 1] = 1; g[p + 1] = 1; g[p - w] = 1; g[p + w] = 1 } } off = g }
  const m = canvas(w, h); const md = pen(m).createImageData(w, h); const reach = (p, step, most) => { let n = 0; while (n < most && off[p]) { p += step; n += 1 } return [p, n || 1] }
  for (let y = y0 - 1; y <= y1 + 1; y += 1) for (let x = x0 - 1; x <= x1 + 1; x += 1) {
    const p = y * w + x; if (!off[p]) continue
    let sum = 0; const col = [0, 0, 0]
    for (const [step, most] of [[-1, x], [1, w - 1 - x], [-w, y], [w, h - 1 - y]]) { const [q, n] = reach(p, step, most); if (off[q] || lum(q) > limit + 12) continue; const k = 1 / (n * n); sum += k; for (let t = 0; t < 3; t += 1) col[t] += d[q * 4 + t] * k }
    for (let t = 0; t < 3; t += 1) md.data[p * 4 + t] = sum ? col[t] / sum : limit - 26; md.data[p * 4 + 3] = 255
  }
  // then the fill is evened out against the clean glass round it, so no streaks show
  const spots = []; for (let y = y0 - 1; y <= y1 + 1; y += 1) for (let x = x0 - 1; x <= x1 + 1; x += 1) if (off[y * w + x]) spots.push(y * w + x)
  const at = (p, t) => (off[p] ? soft[p * 3 + t] : d[p * 4 + t]); const soft = new Float32Array(w * h * 3); for (const p of spots) for (let t = 0; t < 3; t += 1) soft[p * 3 + t] = md.data[p * 4 + t]
  for (let n = 0; n < 160; n += 1) for (const p of spots) for (let t = 0; t < 3; t += 1) { let sum = 0; let k = 0; for (const q of [p - 1, p + 1, p - w, p + w]) { if (!off[q] && lum(q) > limit + 12) continue; sum += at(q, t); k += 1 } if (k) soft[p * 3 + t] = sum / k }
  for (const p of spots) for (let t = 0; t < 3; t += 1) md.data[p * 4 + t] = soft[p * 3 + t]
  pen(m).putImageData(md, 0, 0); const x = pen(c); x.save(); x.imageSmoothingQuality = 'high'; x.globalCompositeOperation = 'source-atop'; x.drawImage(m, X0, Y0, W0, H0); x.restore(); return true
}
// Head and tail lights that are really on in the photo: small, very bright
// spots. A pale car, where everything is bright, simply gets none.
const lampsFrom = (c, spots, w, h) => {
  const m = canvas(w, h); const mx = pen(m); const md = mx.createImageData(w, h); for (const b of spots) for (const p of b.px) md.data[p * 4 + 3] = 255; mx.putImageData(md, 0, 0)
  const g = canvas(c.width / 2, c.height / 2); const x = pen(g); x.imageSmoothingQuality = 'high'; x.drawImage(m, 0, 0, g.width, g.height); x.globalCompositeOperation = 'source-in'; x.drawImage(c, 0, 0, g.width, g.height)
  return { canvas: g, spots: spots.slice(0, 4).map((b) => [(b.x0 + b.x1 + 1) / 2 / w, (b.y0 + b.y1 + 1) / 2 / h, Math.sqrt(b.n / (w * h))]) }
}
// On a white or shiny car the paint is as bright as the lamps. What gives a
// lamp away there is the dark glass round it.
function stripsOf(c) {
  const w = 600; const h = Math.max(8, Math.round(600 * c.height / c.width)); const s = canvas(w, h); pen(s).imageSmoothingQuality = 'high'; pen(s).drawImage(c, 0, 0, w, h); const d = pen(s).getImageData(0, 0, w, h).data
  const lum = (p) => (d[p * 4] + d[p * 4 + 1] + d[p * 4 + 2]) / 3; const sum = new Float64Array((w + 1) * (h + 1))
  for (let y = 0; y < h; y += 1) for (let x = 0, n = 0; x < w; x += 1) { const p = y * w + x; n += d[p * 4 + 3] > 200 && lum(p) < 85 ? 1 : 0; sum[(y + 1) * (w + 1) + x + 1] = sum[y * (w + 1) + x + 1] + n }
  const on = new Uint8Array(w * h); const r = 15
  for (let y = Math.round(h * 0.28); y < h * 0.62; y += 1) for (let x = 0; x < w; x += 1) {
    const p = y * w + x; if (d[p * 4 + 3] < 250 || lum(p) < 218 || Math.max(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]) - Math.min(d[p * 4], d[p * 4 + 1], d[p * 4 + 2]) > 95) continue
    const a = Math.max(0, x - r); const b = Math.min(w, x + r + 1); const e = Math.max(0, y - r); const f = Math.min(h, y + r + 1); if ((sum[f * (w + 1) + b] - sum[e * (w + 1) + b] - sum[f * (w + 1) + a] + sum[e * (w + 1) + a]) / ((b - a) * (f - e)) > 0.36) on[p] = 1
  }
  let spots = blobs(on, w, h, 5).filter((b) => b.x1 - b.x0 < w * 0.2 && b.y1 - b.y0 < h * 0.16)
    // chrome is as bright, but only a lamp that is on has that cold, slightly green white
    .filter((b) => b.px.reduce((q, p) => q + d[p * 4 + 1] - d[p * 4], 0) / b.n >= 2.5).sort((a, b) => b.n - a.n); if (!spots.length || spots[0].n < 14) return null
  const top = spots[0]; const mid = (b) => (b.y0 + b.y1) / 2; spots = spots.filter((b) => b.n >= top.n * 0.12 && Math.abs(mid(b) - mid(top)) < h * 0.1).slice(0, 8)
  return lampsFrom(c, spots, w, h)
}
function lightsOf(c, shot) {
  const w = 300; const h = Math.max(8, Math.round(300 * c.height / c.width)); const s = canvas(w, h); pen(s).drawImage(c, 0, 0, w, h); const d = pen(s).getImageData(0, 0, w, h).data
  const on = new Uint8Array(w * h); let car = 0; let pale = 0; const red = shot === 'rear'
  for (let p = 0; p < on.length; p += 1) {
    if (d[p * 4 + 3] < 200) continue
    car += 1; pale += (d[p * 4] + d[p * 4 + 1] + d[p * 4 + 2]) / 3; const y = Math.floor(p / w) / h; const [r, g, b] = [d[p * 4], d[p * 4 + 1], d[p * 4 + 2]]
    if (y > 0.36 && y < 0.88) on[p] = red ? (r > 222 && r - g > 75 && r - b > 95 && g > 40 ? 1 : 0) : (Math.min(r, g, b) > 208 ? 1 : 0)
  }
  let bright = 0; for (const v of on) bright += v
  if (!red && (pale / car > 118 || bright > car * 0.02)) return stripsOf(c)
  if (!bright || bright > car * 0.05) return null
  const spots = blobs(on, w, h, 3).filter((b) => b.x1 - b.x0 < w * 0.26 && b.y1 - b.y0 < h * 0.2 && (red || (b.y0 + b.y1) / 2 < h * 0.6 || ((b.x1 - b.x0 + 1) / (b.y1 - b.y0 + 1) > 1.5 && b.x1 - b.x0 < w * 0.12))).sort((a, b) => b.n - a.n).filter((b, _, all) => b.n >= all[0].n * 0.2).slice(0, 6)
  if (!spots.length) return null
  // seen from the front, something bright right between two lamps is the badge
  const at = (b) => (b.x0 + b.x1) / 2 / w; const pair = !red && spots.some((b) => at(b) < 0.35) && spots.some((b) => at(b) > 0.65)
  if (pair) return lampsFrom(c, spots.filter((b) => at(b) < 0.38 || at(b) > 0.62), w, h)
  return lampsFrom(c, spots, w, h)
}

function dress(c, shot) {
  const w = c.width; const h = c.height; const img = pen(c).getImageData(0, 0, w, h); const d = img.data
  const bottoms = Array.from({ length: w }, (_, x) => { for (let y = h - 1; y >= 0; y -= 1) if (d[(y * w + x) * 4 + 3] > 120) return y; return -1 })
  const tops = (at) => { const x = Math.round(w * at); for (let y = 0; y < h; y += 1) if (d[(y * w + x) * 4 + 3] > 120) return y; return h }
  const g = groundLine(bottoms)
  // the reflection: each column turned over at the floor, fading down
  const extra = Math.round(h * 0.6); const r = canvas(w, h + extra); const rx = pen(r); const ri = rx.createImageData(w, h + extra); const q = ri.data
  for (let x = 0; x < w; x += 1) for (let y = Math.max(0, Math.ceil(g[x])); y < h + extra; y += 1) {
    const from = Math.round(2 * g[x] - y); if (from < 0 || from >= h) continue
    const a = (1 - clamp((y - g[x]) / (h * 0.55))) ** 1.6; const p = (y * w + x) * 4; const s = (from * w + x) * 4
    q[p] = d[s] * 0.82; q[p + 1] = d[s + 1] * 0.82; q[p + 2] = d[s + 2] * 0.82; q[p + 3] = d[s + 3] * a
  }
  rx.putImageData(ri, 0, 0)
  const blur = canvas(w / 7, (h + extra) / 11); const bx = pen(blur); bx.imageSmoothingQuality = 'high'; bx.drawImage(r, 0, 0, blur.width, blur.height)
  // the shadow where it stands
  const pad = 60; const sh = canvas((w + pad * 2) / 6, (h + pad * 2) / 6); const sx = pen(sh); sx.scale(1 / 6, 1 / 6); sx.shadowColor = '#000'; sx.shadowBlur = 6; sx.fillStyle = '#000'; sx.beginPath()
  for (let x = 0; x < w; x += 6) sx.lineTo(x + pad, g[x] + pad); for (let x = w - 1; x > 0; x -= 6) sx.lineTo(x + pad, g[x] - h * 0.09 + pad); sx.closePath(); sx.fill()
  const night = canvas(w / 2, h / 2); const nx = pen(night); nx.drawImage(c, 0, 0, night.width, night.height); nx.globalCompositeOperation = 'source-in'; nx.fillStyle = '#050608'; nx.fillRect(0, 0, night.width, night.height)
  return { car: c, w, h, reflection: blur, rh: h + extra, shadow: sh, pad, night, lights: lightsOf(c, shot), right: tops(0.1) <= tops(0.9), sheen: canvas(w / 2, h / 2) }
}

// Another dealer's plate or phone number, covered on a car lifted out of its
// photo. True when something was covered.
// The writing on the glass is only wiped on a car that also wears a dealer's
// plate: without one, bright spots inside a car could be taken for letters.
const cover = (c, plates) => { for (const b of plates) wipeSign(c, b); for (const b of plates) paintPlate(c, b); return plates.length > 0 }
// A plate is never less than a sixteenth of its car's height: smaller yellow spots are lamps and stickers.
export const plateSized = (plateHeight, carHeight) => plateHeight >= carHeight * 0.06
export function coverDealer(c) { return cover(c, findPlates(c).filter((b) => plateSized(b.h, c.height))) }
// The same on a whole photo. Buildings and hedges can look like a plate too, so
// only what stands on the car counts. Only the covered spots are painted: every
// other part of the photo stays exactly as it was taken.
export async function coverPhoto(photo, onStage) {
  if (!findPlates(photo).length) return null
  return cleanOf(photo, await liftProduct(photo, { dark: true, onStage }))
}
function cleanOf(photo, cut) {
  const maybe = cut.at ? findPlates(photo) : []; if (!maybe.length) return null
  const X = cut.at.x * photo.width; const Y = cut.at.y * photo.height; const W0 = cut.at.w * photo.width; const H0 = cut.at.h * photo.height
  const s = canvas(200, 200); pen(s).drawImage(cut.canvas, 0, 0, 200, 200); const a = pen(s).getImageData(0, 0, 200, 200).data
  const onCar = (b) => { let hit = 0; let all = 0; for (let i = -4; i <= 4; i += 1) for (let k = -4; k <= 4; k += 1) { const u = Math.floor((b.x + b.w * i / 9 - X) / W0 * 200); const v = Math.floor((b.y + b.slope * b.w * i / 9 + b.h * k / 9 - Y) / H0 * 200); all += 1; if (u >= 0 && v >= 0 && u < 200 && v < 200 && a[(v * 200 + u) * 4 + 3] > 120) hit += 1 } return hit > all * 0.5 }
  const plates = maybe.filter((b) => plateSized(b.h, H0) && onCar(b)); if (!plates.length) return null
  const o = canvas(photo.width, photo.height); pen(o).drawImage(photo, 0, 0); cover(o, plates); return o
}
// For a car already lifted out of `photo`: the cleaned photo is laid over it.
export function coverCut(photo, cut) {
  const o = cleanOf(photo, cut); if (!o) return cut.at ? false : coverDealer(cut.canvas)
  const c = cut.canvas; const x = pen(c); x.save(); x.globalCompositeOperation = 'source-atop'; x.drawImage(o, cut.at.x * o.width, cut.at.y * o.height, cut.at.w * o.width, cut.at.h * o.height, 0, 0, c.width, c.height); x.restore(); return true
}
// Covering by hand, in a box (0 to 1) drawn on the photo. 'plate' puts a
// ZaMarket plate there; 'smooth' fills it from the colours round its edge.
export function coverBox(photo, r, how) {
  const o = canvas(photo.width, photo.height); const x = pen(o); x.drawImage(photo, 0, 0)
  const bx = Math.round(r.x * o.width); const by = Math.round(r.y * o.height); const bw = Math.max(4, Math.round(r.w * o.width)); const bh = Math.max(4, Math.round(r.h * o.height))
  if (how === 'plate') { platePaint(x, bx + bw / 2, by + bh / 2, bw, bh); return o }
  const k = Math.min(1, 160 / Math.max(bw, bh)); const w = Math.max(4, Math.round(bw * k)) + 2; const h = Math.max(4, Math.round(bh * k)) + 2; const s = canvas(w, h)
  const mx = bw / (w - 2); const my = bh / (h - 2); pen(s).drawImage(photo, bx - mx, by - my, bw + mx * 2, bh + my * 2, 0, 0, w, h)
  const im = pen(s).getImageData(0, 0, w, h); im.data.set(fillInside(im.data, w, h)); pen(s).putImageData(im, 0, 0)
  x.imageSmoothingQuality = 'high'; x.drawImage(s, 1, 1, w - 2, h - 2, bx, by, bw, bh); return o
}
// Everything but the outer line is replaced by an even blend of that line.
export function fillInside(d, w, h) {
  const v = Float32Array.from(d)
  for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x += 1) for (let t = 0; t < 3; t += 1) {
    const l = d[y * w * 4 + t]; const r = d[(y * w + w - 1) * 4 + t]; const u = d[x * 4 + t]; const b = d[((h - 1) * w + x) * 4 + t]; const a = [1 / x, 1 / (w - 1 - x), 1 / y, 1 / (h - 1 - y)]
    v[(y * w + x) * 4 + t] = (l * a[0] + r * a[1] + u * a[2] + b * a[3]) / (a[0] + a[1] + a[2] + a[3])
  }
  for (let n = 0; n < 200; n += 1) for (let y = 1; y < h - 1; y += 1) for (let x = 1; x < w - 1; x += 1) { const p = (y * w + x) * 4; for (let t = 0; t < 3; t += 1) v[p + t] = (v[p + t - 4] + v[p + t + 4] + v[p + t - w * 4] + v[p + t + w * 4]) / 4 }
  return Uint8ClampedArray.from(v)
}

const ready = new Map()
const keyOf = (img, shot) => `${img?.currentSrc || img?.src || ''}|${shot === 'rear' ? 'rear' : 'front'}`
const cleaned = new Map(); const srcOf = (img) => img?.currentSrc || img?.src || ''
const cleanPhoto = (img) => cleaned.get(srcOf(img)) || img
export const roomCar = (img, shot) => ready.get(keyOf(img, shot)) || null
// Every outside photo of the video, lifted out once and kept for the visit.
// One that cannot be lifted is shown as the whole photo instead.
export async function readyShowroom(slides, imgs, onStage) {
  const { loadPosterFont } = await import('./brandPoster.js'); await loadPosterFont().catch(() => {})
  let n = 0; const jobs = slides.map((s, i) => [s, imgs[i]]).filter(([s, img]) => s.type === 'room' && OUTSIDE.includes(s.shot) && img)
  const need = [...new Map(jobs.map(([s, img]) => [keyOf(img, s.shot), [s, img]])).entries()].filter(([k]) => !ready.has(k))
  for (const [k, [s, img]] of need) {
    n += 1; onStage?.(`Bringing the car into the showroom… ${n} of ${need.length}`)
    try {
      const f = Math.min(1, 1400 / Math.max(img.naturalWidth || img.width, img.naturalHeight || img.height)); const c = canvas((img.naturalWidth || img.width) * f, (img.naturalHeight || img.height) * f); pen(c).drawImage(img, 0, 0, c.width, c.height)
      const cut = await liftProduct(c, { dark: true }); const shape = cut.w / cut.h; const big = cut.w * cut.h > c.width * c.height * 0.1 && shape > 1.02 && shape < 3.6
      if (big) coverCut(c, cut); ready.set(k, big ? { ...dress(cut.canvas, s.shot), at: cut.at || null } : null)
    } catch (e) { if (/did not load/.test(e?.message || '')) throw e; console.warn('[showroom]', e); ready.set(k, null) }
    await new Promise((ok) => setTimeout(ok, 0))
  }
  // Close-ups use the photo itself: another dealer's plate is covered there too.
  for (const [i, s] of slides.entries()) {
    const img = imgs[i]; if (s.type !== 'room' || OUTSIDE.includes(s.shot) || !img || Array.isArray(img) || cleaned.has(srcOf(img))) continue
    try { const c = canvas(img.naturalWidth || img.width, img.naturalHeight || img.height); pen(c).drawImage(img, 0, 0, c.width, c.height); cleaned.set(srcOf(img), await coverPhoto(c)) } catch { cleaned.set(srcOf(img), null) }
  }
}
export const showroomReady = (slides, imgs) => slides.every((s, i) => s.type !== 'room' || !OUTSIDE.includes(s.shot) || !imgs[i] || ready.has(keyOf(imgs[i], s.shot)))

// ---- the room itself: a real space seen through a camera --------------------
const FOCAL = 1500; const EYE = 850; const RX = 6.4; const RY = 7.4; const BACK = 16
const TUBES = [-4.3, -1.45, 1.45, 4.3]; const BANKS = [[2.2, 4.4], [4.9, 7.1], [7.6, 9.8], [10.3, 12.5], [13, 15.4]]
const ON = [1, 1, 1, 1, 1]
const see = (x, y, z, m) => { const d = Math.max(0.35, z - m.z); return [540 + (x - m.x) * FOCAL / d, EYE + (m.h - y) * FOCAL / d] }
const shape = (q, pts) => { q.beginPath(); pts.forEach(([x, y], i) => (i ? q.lineTo(x, y) : q.moveTo(x, y))); q.closePath(); q.fill() }
function mark(c, x, y, w, ink, accent = VIOLET) {
  c.save(); c.translate(x, y); const k = w / 728; c.scale(k, k); c.translate(-140, -330); c.translate(80, 314.286); c.scale(MARK_BOX.size / 679.545, MARK_BOX.size / 679.545)
  c.fillStyle = ink; c.fill(new Path2D(MARK_CREAM), 'evenodd'); c.fillStyle = accent; c.fill(new Path2D(MARK_VIOLET), 'evenodd'); c.restore()
}
let above; let below; let haze
function hall(q, m, L, s) {
  const P = (x, y, z) => see(x, s * y, z, m); const all = L.reduce((a, b) => a + b, 0) / 5; const k = L[4]
  const lum = (v) => { const n = Math.round(v); return `rgb(${n + 2},${n + 3},${n + 6})` }
  q.fillStyle = '#07080A'; q.fillRect(0, 0, W, H)
  let g = q.createLinearGradient(0, P(0, RY, BACK)[1], 0, s > 0 ? 0 : H); g.addColorStop(0, lum(26 * all + 7)); g.addColorStop(1, lum(7 * all + 4)); q.fillStyle = g
  shape(q, [P(-RX, RY, m.z + 0.5), P(RX, RY, m.z + 0.5), P(RX, RY, BACK), P(-RX, RY, BACK)])
  for (const sx of [-1, 1]) for (let z = 0; z < 16; z += 2) {
    const z0 = Math.max(z, m.z + 0.4); const z1 = z + 1.94; if (z1 <= z0) continue
    const v = L[clamp(Math.floor((z - 1) / 2.7), 0, 4)]; const a = P(sx * RX, 0, z0); const b = P(sx * RX, RY, z0)
    g = q.createLinearGradient(0, b[1], 0, a[1]); g.addColorStop(0, lum(64 * v + 8)); g.addColorStop(0.5, lum(38 * v + 7)); g.addColorStop(1, lum(22 * v + 5)); q.fillStyle = g; shape(q, [a, b, P(sx * RX, RY, z1), P(sx * RX, 0, z1)])
  }
  const n = 22; const tl = P(-RX, RY, BACK); const br = P(RX, 0, BACK); const w = (br[0] - tl[0]) / n
  g = q.createLinearGradient(0, tl[1], 0, br[1]); g.addColorStop(0, lum(96 * k + 9)); g.addColorStop(0.42, lum(56 * k + 8)); g.addColorStop(1, lum(36 * k + 6)); q.fillStyle = g
  for (let i = 0; i < n; i += 1) q.fillRect(tl[0] + i * w, Math.min(tl[1], br[1]), w * 0.9, Math.abs(br[1] - tl[1]))
  q.save()
  for (const x of TUBES) BANKS.forEach(([z0, z1], i) => {
    const v = L[i]; if (z1 <= m.z + 0.5) return
    const a = Math.max(z0, m.z + 0.5); const Q = [P(x - 0.11, RY - 0.02, a), P(x + 0.11, RY - 0.02, a), P(x + 0.11, RY - 0.02, z1), P(x - 0.11, RY - 0.02, z1)]
    q.shadowColor = `rgba(235,240,255,${0.85 * v})`; q.shadowBlur = 34; q.fillStyle = v > 0.02 ? `rgba(250,251,255,${0.12 + 0.88 * v})` : '#15171B'; shape(q, Q); if (v > 0.3) { q.shadowBlur = 70; shape(q, Q) }
  })
  q.restore(); q.save(); q.shadowColor = `rgba(235,240,255,${0.9 * k})`; q.shadowBlur = 22; q.fillStyle = `rgba(246,248,255,${0.9 * k})`; q.fillRect(tl[0], P(0, 0.12, BACK)[1] - 2.5, br[0] - tl[0], 5); q.restore()
  if (k > 0.02) {
    q.save(); q.globalAlpha = k; const [sx, sy] = P(0, 5.75, BACK); const u = FOCAL / (BACK - m.z); q.translate(sx, sy); if (s < 0) q.scale(1, -1); q.shadowColor = 'rgba(255,255,255,.55)'; q.shadowBlur = 26
    const zw = u * 0.74; q.font = font(800, u * 0.66); q.textAlign = 'left'; q.textBaseline = 'alphabetic'; const all2 = zw * 1.25 + q.measureText('ZaMarket').width; mark(q, -all2 / 2, -zw * 0.21, zw, '#fff'); q.fillStyle = '#fff'; q.fillText('ZaMarket', -all2 / 2 + zw * 1.25, u * 0.235); q.restore()
  }
}
function room(c, m, L) {
  above ||= canvas(540, 960); below ||= canvas(540, 960); haze ||= canvas(108, 160)
  for (const [q0, s] of [[above, 1], [below, -1]]) { const q = q0.getContext('2d'); q.setTransform(0.5, 0, 0, 0.5, 0, 0); hall(q, m, L, s) }
  const hx = haze.getContext('2d'); hx.imageSmoothingQuality = 'high'; hx.drawImage(below, 0, 0, haze.width, haze.height)
  const lit = L.reduce((a, b) => a + b, 0) / 5; const y = see(0, 0, BACK, m)[1]
  c.drawImage(above, 0, 0, W, H); c.save(); c.beginPath(); const near = [see(RX, 0, m.z + 0.4, m), see(-RX, 0, m.z + 0.4, m)]
  c.moveTo(...see(-RX, 0, BACK, m)); c.lineTo(...see(RX, 0, BACK, m)); c.lineTo(...near[0]); c.lineTo(near[0][0], H); c.lineTo(near[1][0], H); c.lineTo(...near[1]); c.clip()
  c.fillStyle = '#08090B'; c.fillRect(0, 0, W, H); c.globalAlpha = 0.5; c.imageSmoothingQuality = 'high'; c.drawImage(haze, 0, 0, W, H); c.globalAlpha = 1
  const g = c.createLinearGradient(0, y, 0, H); g.addColorStop(0, `rgba(70,76,88,${0.32 * lit})`); g.addColorStop(0.35, `rgba(30,33,39,${0.25 * lit})`); g.addColorStop(1, 'rgba(6,7,9,.75)'); c.fillStyle = g; c.fillRect(0, y, W, H); c.restore()
}
// The car at (x, z) in the room. Returns where it stands on screen.
function park(c, car, o, m, L) {
  const lamps = o.lamps || car.lights
  const d = o.z - m.z; const w = o.w * FOCAL / d; const k = w / car.w; const h = car.h * k; const x = 540 - m.x * FOCAL / d - w / 2; const y = EYE + m.h * FOCAL / d - h
  const lit = L.reduce((a, b) => a + b, 0) / 5; const dim = (lamps ? 0.88 : 0.78) * (1 - lit)
  c.save(); c.imageSmoothingQuality = 'high'; c.globalAlpha = 0.62 * lit ** 1.4; c.drawImage(car.reflection, x, y, w, car.rh * k); c.globalAlpha = 0.95; c.drawImage(car.shadow, x - car.pad * k, y - car.pad * k, w + car.pad * 2 * k, h + car.pad * 2 * k); c.globalAlpha = 1
  c.drawImage(car.car, x, y, w, h); if (dim > 0.01) { c.globalAlpha = dim; c.drawImage(car.night, x, y, w, h) } c.restore()
  // the ceiling lights sliding over the paint as you walk; in the dark, one
  // faint line that shows its shape
  const s = car.sheen; const q = s.getContext('2d'); q.globalCompositeOperation = 'source-over'; q.clearRect(0, 0, s.width, s.height); const step = s.width * 0.5; const wide = s.width * 0.11
  for (let i = -1; i < 4; i += 1) { const cx = i * step + ((o.sheen * s.width * 1.4) % step); const g = q.createLinearGradient(cx - wide, 0, cx + wide, 0); g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.5, 'rgba(255,255,255,.55)'); g.addColorStop(1, 'rgba(255,255,255,0)'); q.save(); q.transform(1, 0, -0.55, 1, s.width * 0.17, 0); q.fillStyle = g; q.fillRect(cx - wide, 0, wide * 2, s.height); q.restore() }
  q.globalCompositeOperation = 'destination-in'; q.drawImage(car.car, 0, 0, s.width, s.height)
  c.save(); if (lit > 0.05) { c.globalCompositeOperation = 'soft-light'; c.globalAlpha = 0.55 * lit; c.drawImage(s, x, y, w, h) } if (!lamps && dim > 0.3) { c.globalCompositeOperation = 'screen'; c.globalAlpha = 0.42 * dim; c.drawImage(s, x, y, w, h) } c.restore()
  if (lamps && o.glow > 0) {
    c.save(); c.globalAlpha = o.glow; c.globalCompositeOperation = 'lighten'; if (lamps.canvas) c.drawImage(lamps.canvas, x, y, w, h); c.globalCompositeOperation = 'screen'; const base = EYE + m.h * FOCAL / d; const col = o.red ? '255,60,40' : '255,246,228'
    const spot = (X, Y, R, a, flat = 1) => { c.save(); c.translate(X, Y); c.scale(1, flat); const g = c.createRadialGradient(0, 0, 0, 0, 0, R); g.addColorStop(0, `rgba(${col},${a})`); g.addColorStop(0.3, `rgba(${col},${a * 0.3})`); g.addColorStop(1, `rgba(${col},0)`); c.fillStyle = g; c.fillRect(-R, -R, R * 2, R * 2); c.restore() }
    for (const [lx, ly, size] of lamps.spots) {
      const X = x + lx * w; const Y = y + ly * h; spot(X, Y, w * (0.1 + size * 2.4), 0.5); spot(X, base + (base - Y) * 0.5, w * 0.24, 0.1)
      // the moment they come on in the dark: a wide bloom, a streak, and light on the floor
      if (o.flare > 0) { const f = Math.min(1, o.flare); spot(X, Y, w * 0.34, 0.5 * f); spot(X, Y, w * 0.5, 0.85 * f, 0.035); spot(X, Y, w * 0.05, 1 * f); spot(X, base + h * 0.12, w * 0.4, 0.28 * f, 0.3) }
    }
    c.restore()
  }
  return { x, y, w, h }
}
function shade(c) {
  let g = c.createRadialGradient(540, 900, 620, 540, 900, 1250); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.55)'); c.fillStyle = g; c.fillRect(0, 0, W, H)
  g = c.createLinearGradient(0, 1330, 0, H); g.addColorStop(0, 'rgba(6,7,9,0)'); g.addColorStop(0.5, 'rgba(6,7,9,.55)'); g.addColorStop(1, 'rgba(6,7,9,.82)'); c.fillStyle = g; c.fillRect(0, 1330, W, H)
}

// ---- words ------------------------------------------------------------------
function rows(c, text, size, weight, width) {
  c.font = font(weight, size); const list = []
  for (const l of String(text || '').split('\n')) { let cur = ''; for (const w of l.trim().split(/\s+/).filter(Boolean)) { const next = cur ? `${cur} ${w}` : w; if (cur && c.measureText(next).width > width) { list.push(cur); cur = w } else cur = next } if (cur) list.push(cur) }
  return list
}
// One violet tile with its icon, as beside every fact and feature.
function tile(c, name, x, y, size, k) { c.save(); c.translate(x + size / 2, y + size / 2); c.scale(k, k); c.fillStyle = VIOLET; c.beginPath(); c.roundRect(-size / 2, -size / 2, size, size, size * 0.26); c.fill(); drawIcon(c, name, -size * 0.31, -size * 0.31, size * 0.62, '#fff', 2.1); c.restore() }
// The details, two across: what a buyer asks first, each with its icon.
function table(c, list, t, fade) {
  const n = Math.min(6, list.length); const h = 136; const gap = 16; const w = 468; const top = 1752 - Math.ceil(n / 2) * (h + gap)
  for (let i = 0; i < n; i += 1) {
    const [label, value] = list[i]; const a = part(t, i * 0.13, 0.4); if (!a) continue
    const x = i % 2 ? 556 : 56; const y = top + Math.floor(i / 2) * (h + gap) + (1 - out(a)) * 46
    c.save(); c.globalAlpha *= fade * soft(a); c.fillStyle = 'rgba(16,18,22,.84)'; c.beginPath(); c.roundRect(x, y, w, h, 28); c.fill(); c.strokeStyle = 'rgba(255,255,255,.16)'; c.lineWidth = 2; c.stroke()
    tile(c, ROW_ICONS[label] || iconFor(`${label} ${value}`) || 'check', x + 24, y + 26, 84, back(part(t, i * 0.13 + 0.08, 0.4)))
    c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.font = font(600, 30); c.fillStyle = '#B4BAC4'; c.fillText(label, x + 132, y + 54)
    let size = 46; c.font = font(800, size); while (c.measureText(value).width > w - 156 && size > 24) { size -= 1; c.font = font(800, size) } c.fillStyle = '#fff'; c.fillText(value, x + 132, y + 104); c.restore()
  }
}
// Lines that name a fact or a feature get its icon; a plain line stays plain.
function marked(c, s, t, fade) {
  const list = String(s.line || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 5).map((x) => { const name = iconFor(x) || (s.ticks ? 'check' : ''); return { name, text: name ? x.replace(/\.$/, '') : x } })
  if (!list.some((x) => x.name)) return false
  let big = 74; c.save(); c.textAlign = 'left'; c.textBaseline = 'middle'; const marks = list.filter((x) => x.name)
  c.font = font(800, big); while (marks.some((x) => c.measureText(x.text).width > 800) && big > 62) { big -= 2; c.font = font(800, big) }
  const heightOf = (x) => (x.name ? 124 : 128); let small = 46; if (s.sub && list.length === 1) while (small > 38 && rows(c, s.sub, small, 600, 850).length > 1) small -= 1
  const why = s.sub && list.length === 1 ? rows(c, s.sub, small, 600, rows(c, s.sub, small, 600, 850).length > 1 ? 700 : 850).slice(0, 2) : []; c.font = font(800, big); let y = 1752 - list.reduce((a, x) => a + heightOf(x), 0) - why.length * 58
  if (s.kicker && s.shot !== 'photo') { c.save(); c.globalAlpha *= fade * part(t, 0, 0.3); c.font = font(800, 84); c.fillStyle = '#fff'; c.fillText(s.kicker, 60, y - 74); c.restore() }
  list.forEach((x, i) => {
    const at = i * 0.22; const a = part(t, at, 0.4); const h = heightOf(x); c.save(); c.globalAlpha *= fade * soft(a); const slide = (1 - out(a)) * 60
    if (x.name) { tile(c, x.name, 60, y + 12, 100, back(part(t, at, 0.45))); let own = big; c.font = font(800, own); while (c.measureText(x.text).width > 830 && own > 34) { own -= 2; c.font = font(800, own) } c.fillStyle = '#fff'; c.fillText(x.text, 190 + slide, y + 64) } else { let size = 104; c.font = font(800, size); while (c.measureText(x.text).width > 950 && size > 48) { size -= 2; c.font = font(800, size) } if ('letterSpacing' in c) c.letterSpacing = `${-0.03 * size}px`; c.fillStyle = '#fff'; c.fillText(x.text, 60 + slide, y + 60) }
    c.restore(); y += h
  })
  why.forEach((l, i) => { c.save(); c.globalAlpha *= fade * part(t, 0.6 + i * 0.12, 0.45); c.font = font(600, small); c.fillStyle = 'rgba(255,255,255,.92)'; c.fillText(l, 190, y + 22 + i * 58); c.restore() })
  c.restore(); return true
}
function words(c, s, t, fade = 1) {
  if (fade <= 0 || wantsRing(s)) return // a feature with a ring has its name beside it
  if (s.rows?.length && s.line === DETAILS) return table(c, s.rows, t, fade) // other words typed over it are shown instead
  if (marked(c, s, t, fade)) return
  const text = s.line || (s.rows || []).slice(0, 3).map((r) => `${r[1]}`).join('\n'); if (!text && !s.sub) return
  c.save(); c.globalAlpha *= fade; c.textAlign = 'left'; c.textBaseline = 'alphabetic'
  let size = 128; let L = rows(c, text, size, 800, 1000)
  const own = String(text).split('\n').filter((x) => x.trim()).length
  while (size > 60 && ((own > 1 && L.length > own && size > 88) || L.length > 3 || (L.length > 2 && size > 104) || L.some((l) => c.measureText(l).width * 0.95 > 955))) { size -= 4; L = rows(c, text, size, 800, 1000) }
  L = L.slice(0, 4); const lead = size * 1.08; let y = 1690 - (L.length - 1) * lead - (s.sub ? 40 : 0)
  if (s.kicker && s.shot !== 'photo') { c.font = font(700, 40); c.fillStyle = 'rgba(255,255,255,.8)'; c.globalAlpha = fade * part(t, 0, 0.3); c.fillText(s.kicker, 66, y - size * 0.98); c.globalAlpha = fade }
  let n = 0
  for (const l of L) {
    c.save(); c.beginPath(); c.rect(0, y - size * 0.86, W, size * 1.16); c.clip(); c.font = font(800, size); if ('letterSpacing' in c) c.letterSpacing = `${-0.04 * size}px`
    const gap = c.measureText(' ').width + size * 0.06; let x = 64; c.fillStyle = '#fff'
    for (const w of l.split(' ')) { const k = out(part(t, n * 0.07, 0.6)); c.fillText(w, x, y + (1 - k) * size * 1.18); x += c.measureText(w).width + gap; n += 1 }
    c.restore(); y += lead
  }
  if (s.sub) { c.globalAlpha = fade * part(t, 0.4, 0.4); c.font = font(700, 44); c.fillStyle = '#fff'; c.fillText(rows(c, s.sub, 44, 700, 950)[0] || '', 66, y - lead + 84) }
  c.restore()
}
function corner(c) { mark(c, 64, 92, 128, '#fff'); c.save(); c.font = font(800, 50); c.textAlign = 'left'; c.textBaseline = 'alphabetic'; c.fillStyle = '#fff'; c.fillText('ZaMarket', 210, 140); c.restore() }

// ---- one scene's picture ----------------------------------------------------
const lightsAt = (p) => [0, 1, 2, 3, 4].map((i) => { const a = 0.33 + (4 - i) * 0.05; if (p < a) return 0; return p < a + 0.05 ? 0.5 : mix(0.55, 1, soft(part(p, a + 0.05, 0.12))) })
// Moving in on one feature: from the whole photo (or from the last feature on
// the same photo) until it fills a good part of the screen.
const AIM = [540, 850]
const move = (p) => soft(part(p, 0.04, 0.3))
const reach = (b, ring = true) => (ring ? clamp(Math.min(W * 0.52 / b.w, H * 0.3 / b.h), 1.1, 2.7) : clamp(Math.min(W * 0.8 / b.w, H * 0.44 / b.h), 1.04, 1.5))
function photoView(img, spot, ring) {
  const base = Math.max(W / img.width, H / img.height); const w = img.width * base; const h = img.height * base
  if (!spot) return { k: base * 1.02, x: 0.5, y: 0.5 }
  return { k: base * reach({ w: spot.w * w, h: spot.h * h }, ring), x: spot.x, y: spot.y }
}
function featureShot(c, img, s, from, p) {
  const ring = wantsRing(s); const a = photoView(img, from, from?.ring); const b = photoView(img, s.spot, ring); const q = move(p); const k = mix(a.k, b.k, q) * (1 + 0.03 * p); const w = img.width * k; const h = img.height * k
  const put = (v, size, view, aim) => clamp(aim - v * size, view - size, 0); const aimY = mix(from ? AIM[1] : H * 0.48, s.spot ? AIM[1] : H * 0.48, q)
  const x = put(mix(a.x, b.x, q), w, W, AIM[0]); const y = put(mix(a.y, b.y, q), h, H, aimY)
  c.fillStyle = INK; c.fillRect(0, 0, W, H); c.drawImage(img, x, y, w, h)
  const g = c.createLinearGradient(0, 0, 0, 380); g.addColorStop(0, 'rgba(10,11,13,.85)'); g.addColorStop(1, 'rgba(10,11,13,0)'); c.fillStyle = g; c.fillRect(0, 0, W, 380); corner(c)
  if (ring) ringAt(c, s, x + s.spot.x * w, y + s.spot.y * h, s.spot.w * w, s.spot.h * h, p); else if (s.line) shade(c)
}
// The violet ring draws itself round the feature, then its name comes up beside it.
function ringAt(c, s, x, y, w, h, p) {
  const a = part(p, 0.26, 0.2); if (!a) return
  const rw = clamp(w * 1.16 + 24, 130, 900); const rh = clamp(h * 1.16 + 24, 130, 900); const left = clamp(x - rw / 2, 28, W - 28 - rw); const top = clamp(y - rh / 2, 210, 1560 - rh); const r = Math.min(rw, rh) * 0.28
  c.save(); const len = 2 * (rw + rh); const path = () => { c.beginPath(); c.roundRect(left, top, rw, rh, r) }
  // the rest of the picture steps back a little
  c.save(); c.globalAlpha = 0.42 * soft(a); c.fillStyle = '#07080A'; c.beginPath(); c.rect(0, 0, W, H); c.roundRect(left, top, rw, rh, r); c.fill('evenodd'); c.restore()
  c.setLineDash([len, len]); c.lineDashOffset = len * (1 - io(a)); c.lineCap = 'round'; path(); c.strokeStyle = 'rgba(255,255,255,.9)'; c.lineWidth = 13; c.stroke(); path(); c.strokeStyle = VIOLET; c.lineWidth = 8; c.stroke(); c.restore()
  const b = part(p, 0.36, 0.14); if (!b) return
  const text = String(s.line || '').split('\n')[0].replace(/\.$/, ''); let size = 62; c.save(); c.font = font(800, size); while (c.measureText(text).width > 800 && size > 34) { size -= 2; c.font = font(800, size) }
  const tw = c.measureText(text).width; const bw = tw + 178; const bh = 128; const below = top + rh + 40 + bh < 1640; const by = below ? top + rh + 34 : top - 34 - bh; const bx = clamp(x - bw / 2, 40, W - 40 - bw)
  c.globalAlpha *= soft(b); c.translate(0, (1 - out(b)) * (below ? 40 : -40)); c.fillStyle = 'rgba(14,16,19,.92)'; c.beginPath(); c.roundRect(bx, by, bw, bh, 34); c.fill(); c.strokeStyle = 'rgba(255,255,255,.18)'; c.lineWidth = 2; c.stroke()
  tile(c, iconFor(text) || 'check', bx + 20, by + 20, 88, back(b)); c.textAlign = 'left'; c.textBaseline = 'middle'; c.font = font(800, size); c.fillStyle = '#fff'; c.fillText(text, bx + 132, by + bh / 2 + 2); c.restore()
}
const topShade = (c) => { const g = c.createLinearGradient(0, 0, 0, 380); g.addColorStop(0, 'rgba(10,11,13,.85)'); g.addColorStop(1, 'rgba(10,11,13,0)'); c.fillStyle = g; c.fillRect(0, 0, W, 380); corner(c) }
// Looking at one photo. It is never bent, stretched or zoomed into: a tall
// photo fills the screen, a wide one is shown big with its own soft colours
// above and below, and the view moves across it slowly from one side to the
// other, so every part of it is seen as it was taken.
const softOf = new WeakMap()
function softly(img) {
  if (softOf.has(img)) return softOf.get(img)
  const small = canvas(27, 48); const c = pen(small); const k = Math.max(27 / img.width, 48 / img.height); c.drawImage(img, (27 - img.width * k) / 2, (48 - img.height * k) / 2, img.width * k, img.height * k)
  softOf.set(img, small); return small
}
export function lookFit(iw, ih) {
  const full = H / ih; const wide = W / 0.7 / iw // at least 70% of the photo's width is on screen at once
  const k = Math.max(W / iw, Math.min(full, wide)); const h = ih * k
  return { k, w: iw * k, h, y: h >= H - 1 ? (H - h) / 2 : clamp(H * 0.43 - h / 2, 0, H - h) }
}
function lookShot(c, img, s, b4, p, held) {
  const { w, h, y } = lookFit(img.width, img.height); const q = clamp(p); const go = clamp(mix(q, soft(q), 0.7) + Math.min(0.02, held * 0.01)); const way = (s.turn || 1) > 0 ? go : 1 - go; const x = -(w - W) * way
  c.fillStyle = INK; c.fillRect(0, 0, W, H); c.save(); c.imageSmoothingQuality = 'high'
  if (h < H - 1) { c.drawImage(softly(img), 0, 0, W, H); c.fillStyle = 'rgba(8,9,11,.5)'; c.fillRect(0, 0, W, H) }
  c.drawImage(img, x, y, w, h); c.restore()
  if (h < H - 1) for (const [at, to] of [[y, y - 90], [y + h, y + h + 90]]) { const g = c.createLinearGradient(0, at, 0, to); g.addColorStop(0, 'rgba(0,0,0,.5)'); g.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = g; c.fillRect(0, Math.min(at, to), W, 90) }
  topShade(c); if (s.line) shade(c)
}
function inside(c, img, p) {
  c.fillStyle = INK; c.fillRect(0, 0, W, H); if (!img) return room(c, { x: 0, z: 1, h: 2.1 }, ON)
  const flat = img.width / img.height; const z = 1.02 + 0.09 * p; const k = Math.max(W / img.width, H / img.height) * z; const w = img.width * k; const h = img.height * k; const swing = flat > 1 ? 0.22 : 0.12
  c.drawImage(img, -(w - W) * mix(0.5 - swing, 0.5 + swing, clamp(p)), -(h - H) * 0.55, w, h)
  let g = c.createLinearGradient(0, 960, 0, H); g.addColorStop(0, 'rgba(10,11,13,0)'); g.addColorStop(0.6, 'rgba(10,11,13,.82)'); g.addColorStop(1, 'rgba(10,11,13,.95)'); c.fillStyle = g; c.fillRect(0, 900, W, H)
  g = c.createLinearGradient(0, 0, 0, 460); g.addColorStop(0, 'rgba(10,11,13,.92)'); g.addColorStop(0.35, 'rgba(10,11,13,.68)'); g.addColorStop(1, 'rgba(10,11,13,0)'); c.fillStyle = g; c.fillRect(0, 0, W, 460); corner(c)
}
const fitWidth = (car) => Math.min(4.75, 3.35 * car.w / car.h)
// p: how far into the scene, 0 to 1 (a little over while it leaves).
function picture(c, slides, imgs, i, local, D) {
  const s = slides[i]; const img = Array.isArray(imgs[i]) ? imgs[i][0] : imgs[i]; const p = local / D
  if (s.type === 'room' && s.spot !== undefined && img) {
    const b4 = slides[i - 1]; const from = b4 && b4.photo === s.photo && b4.spot ? { ...b4.spot, ring: wantsRing(b4) } : null; const ring = wantsRing(s); const at = OUTSIDE.includes(s.shot) ? roomCar(img, s.shot) : null
    if (!at) { featureShot(c, cleanPhoto(img), s, from, p); return null }
    // on the car in the room: the camera walks to where that part is in view, and up to it
    const still = { ...s, spot: undefined }; const draw = (w) => picture(c, [still], [img], 0, w * D, D)
    const stand = (b) => { let best = 0.6; let off = 1e9; for (const w of [0, 0.2, 0.4, 0.6, 0.8, 1]) { draw(w); const o = spotOnCar(at, b); if (o && Math.abs(o.x - 540) < off) { off = Math.abs(o.x - 540); best = w } } return best }
    const key = (b) => `${srcOf(img)}|${s.shot}|${b.x},${b.y}`; const placeFor = (b) => { if (!stands.has(key(b))) stands.set(key(b), stand(b)); return stands.get(key(b)) }
    if (!s.spot) { draw(p); return [540, 800] }
    const q = move(p); const to = placeFor(s.spot); const w0 = from ? placeFor(from) : b4 && b4.photo === s.photo && b4.shot === s.shot ? 1 : to; const wide = mix(w0, to, q)
    draw(wide); const b = spotOnCar(at, s.spot); if (!b) return [540, 800]
    const a = from ? spotOnCar(at, from) : null; const k = mix(a ? reach(a, from.ring) : 1, reach(b, ring), q) * (1 + 0.03 * p); const X = mix(a ? a.x : 540, b.x, q); const Y = mix(a ? a.y : 850, b.y, q); const ay = AIM[1]
    c.save(); c.fillStyle = '#000'; c.fillRect(0, 0, W, H); const tx = clamp(AIM[0] - X * k, W - W * k, 0); const ty = clamp(ay - Y * k, H - H * k, 0); c.translate(tx, ty); c.scale(k, k); draw(wide); c.restore()
    if (ring) ringAt(c, s, tx + b.x * k, ty + b.y * k, b.w * k, b.h * k, p); else shade(c)
    return [540, 800]
  }
  const car = s.type === 'room' && OUTSIDE.includes(s.shot) ? roomCar(img, s.shot) : null
  if (img && (s.look || s.shot === 'photo' || (s.whole && !car))) { lookShot(c, cleanPhoto(img), { ...s, spot: null }, null, p, Math.max(0, local - D)); return null }
  if (!car) { inside(c, img && !Array.isArray(img) ? cleanPhoto(img) : img, p); if (s.shot === 'list') { c.fillStyle = 'rgba(8,9,11,.55)'; c.fillRect(0, 0, W, H) } return null }
  let m; let L = ON; const o = { z: 8.4, w: fitWidth(car), sheen: 0.1 + p * 0.3, glow: 0.45 }
  if (s.shot === 'dark' || s.shot === 'front') {
    const second = s.shot === 'front' && i > 0 && slides[i - 1].shot === 'dark' && slides[i - 1].photo === s.photo; const g = s.shot === 'dark' ? p * 0.5 : second ? 0.5 + p * 0.5 : 0.3 + p * 0.6
    m = { h: 2.1, x: mix(0.55, -0.1, soft(clamp(g * 1.15))), z: mix(0.2, 1.35, soft(clamp(g))) + Math.max(0, g - 1) * 0.3 }; o.sheen = g * 0.8
    if (s.shot === 'dark') { L = lightsAt(p); const lit = L.reduce((a, b) => a + b, 0) / 5; o.glow = ((local > 0.28 && local < 0.36) || local > 0.46 ? 1 : 0) * mix(1, 0.55, lit); o.flare = o.glow * (1 - lit * 0.75) * mix(1.25, 1, part(local, 0.46, 0.5)) }
  } else if (s.shot === 'side') {
    const q = clamp(p, 0, 1.2); if (car.w / car.h > 1.85) { const way = car.right ? 1 : -1; m = { h: 1.5, x: way * mix(1.5, -0.75, soft(clamp(q))), z: mix(2.5, 2.8, q) }; o.w = 4.95; o.z = 8.6 } else m = { h: 2.1, x: mix(0.7, -0.4, soft(clamp(q))), z: mix(0.8, 1.3, q) }
    o.sheen = 0.3 + p * 0.5; o.glow = 0
  } else { m = { h: 2.1, x: mix(-0.5, 0.35, soft(clamp(p))), z: mix(1.5, 1.05, soft(clamp(p))) }; o.red = true; o.glow = 0.3 + 0.7 * (part(local, 1, 0.1) - part(local, 1.6, 0.2) * 0.6) }
  // headlights that were off in the photo are switched on in the room, where the check found them
  if (!car.lights && s.lamps && car.at && (s.shot === 'dark' || s.shot === 'front')) { o.lamps = { spots: s.lamps.map((b) => [(b.x - car.at.x) / car.at.w, (b.y - car.at.y) / car.at.h, 0.035]).filter(([u, v]) => u > 0 && u < 1 && v > 0 && v < 1) }; if (!o.lamps.spots.length) delete o.lamps; else if (s.shot === 'front') o.glow = 0.28 }
  if (s.whole) { const q = soft(clamp(p)); const way = s.turn || 1; m = { h: mix(2, 1.75, q), x: way * mix(0.72, -0.12, q), z: mix(-0.1, 1.32, q) }; o.w = Math.min(fitWidth(car) * 1.12, 965 * (o.z - 1.35) / FOCAL) }
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H); room(c, m, L); const at = park(c, car, o, m, L); shade(c)
  const wx = s.shot === 'side' ? (car.right ? 0.66 : 0.34) : 0.5
  PLACE = at; return [clamp(at.x + at.w * wx, 200, 880), at.y + at.h * 0.23]
}
let PLACE = null
const stands = new Map()
// Where a feature is on the car as it stands in the room.
function spotOnCar(car, spot) {
  if (!car.at || !PLACE || !spot) return null
  const u = (spot.x - car.at.x) / car.at.w; const v = (spot.y - car.at.y) / car.at.h; if (u < -0.05 || u > 1.05 || v < -0.05 || v > 1.05) return null
  return { x: PLACE.x + u * PLACE.w, y: PLACE.y + v * PLACE.h, w: spot.w / car.at.w * PLACE.w, h: spot.h / car.at.h * PLACE.h }
}
function zoom(c, x, y, k, draw) { c.save(); c.translate(x, y); c.scale(k, k); c.translate(-x, -y); const r = draw(); c.restore(); return r }
function whip(c, k, a, b, way = 1) { const e = io(k) * W * 1.02 * way; c.save(); c.translate(-e, 0); a(); c.restore(); c.save(); c.translate(W * 1.02 * way - e, 0); c.beginPath(); c.rect(-2, 0, W + 4, H); c.clip(); b(); c.restore() }

// ---- the closing scene, with the link ---------------------------------------
export const STRIP = 1500
function strip(c, t, end, note) {
  const y = mix(H + 10, STRIP, out(part(t, 0, 0.6))); c.save(); c.fillStyle = INK; c.fillRect(0, y, W, H - y + 10); c.fillStyle = VIOLET; c.fillRect(0, y, W, 8); c.textAlign = 'left'; const b = back(part(t, 0.35, 0.45))
  c.save(); c.translate(64, y + 84); c.scale(b, b); let size = 54; c.font = font(800, size); while (c.measureText(end.cta).width > 640 && size > 28) { size -= 2; c.font = font(800, size) } const w = c.measureText(end.cta).width; c.fillStyle = VIOLET; c.beginPath(); c.roundRect(0, -54, w + 100, 108, 54); c.fill(); c.textBaseline = 'middle'; c.fillStyle = '#fff'; c.fillText(end.cta, 50, 4); c.restore()
  c.textBaseline = 'alphabetic'; const line = (text, dy, s0, weight, col) => { let s = s0; c.font = font(weight, s); while (c.measureText(text).width > 690 && s > 18) { s -= 1; c.font = font(weight, s) } c.fillStyle = col; c.fillText(text, 66, y + dy) }
  if (end.link) { line(end.link, 216, 42, 800, '#fff'); line('Scan the code or type the link', 268, 30, 600, '#fff') } if (note) line(note, 340, 27, 600, '#A4ABB6')
  if (end.qr) { const q = back(part(t, 0.5, 0.45)); c.translate(900, y + 178); c.scale(q, q); c.fillStyle = '#fff'; c.beginPath(); c.roundRect(-122, -122, 244, 244, 22); c.fill(); c.imageSmoothingEnabled = false; c.drawImage(end.qr, -108, -108, 216, 216) } c.restore()
}
function closing(c, slides, imgs, t, end) {
  const i = slides.findIndex((s, n) => (s.shot === 'dark' || s.shot === 'front') && roomCar(imgs[n], s.shot)); const car = i >= 0 ? roomCar(imgs[i], 'front') : null
  const m = { h: 2.1, x: mix(0.5, 0, out(part(t, 0, 1.4))), z: mix(1.7, 1, out(part(t, 0, 1.6))) + t * 0.03 }
  c.fillStyle = '#000'; c.fillRect(0, 0, W, H); if (car) { c.save(); c.translate(0, -40); room(c, m, ON); park(c, car, { z: 8.4, w: fitWidth(car), sheen: 0.2 + t * 0.08, glow: 0.45 }, m, ON); c.restore(); shade(c) } else inside(c, imgs.find(Boolean) || null, 0.3 + t * 0.03)
  const [price, ...rest] = String(end?.price || '').split(' · '); c.save(); c.globalAlpha = part(t, 0.5, 0.3); c.fillStyle = '#fff'; c.textBaseline = 'alphabetic'; c.textAlign = 'left'
  if (price) { c.font = font(800, 136); c.save(); if ('letterSpacing' in c) c.letterSpacing = '-7px'; c.fillText(price, 60, 1432); c.restore() }
  c.textAlign = 'right'; const side = rows(c, rest.join(' ').replace(/^negotiable$/i, 'Price negotiable') || end?.title || '', 38, 700, 250).slice(0, 2); side.forEach((l, n) => c.fillText(l, 1016, 1432 - (side.length - 1 - n) * 46)); c.restore()
  strip(c, t - 0.8, { cta: end?.cta || 'Ask about this car', link: end?.link || '', qr: end?.qr }, slides.find((s) => s.note)?.note || 'Virtual showroom.')
}

// t on the video's timeline; D: seconds per scene. Everything that joins two
// scenes happens at the start of the second one, so a voice can hold a scene
// for as long as it likes.
export function drawShowroom(c, t, slides, imgs, end, D) {
  const total = slides.length * D; const last = t >= total; const i = last ? slides.length : Math.min(slides.length - 1, Math.floor(t / D)); const local = t - i * D
  const pic = (n, l) => picture(c, slides, imgs, n, l, D); const now = () => (last ? closing(c, slides, imgs, local, end) : pic(i, local)); const s = slides[i]; const a = slides[i - 1]
  let wait = 0.45
  if (!a) now()
  else {
    const before = D + local; const outA = OUTSIDE.includes(a.shot) && !!roomCar(imgs[i - 1], a.shot); const outB = last || (OUTSIDE.includes(s.shot) && !!roomCar(imgs[i], s.shot))
    if (!last && a.shot === 'dark' && s.shot === 'front' && a.photo === s.photo) { now(); wait = 0.3 }
    else if (!last && s.spot !== undefined && a.photo === s.photo && a.shot === s.shot) now()
    else if (outA && outB) { if (local < 0.6) whip(c, local / 0.6, () => pic(i - 1, before), now); else now(); wait = 0.35 }
    else if (outA) { // in through the window
      const k = part(local, 0, 0.62); if (k < 1) { c.save(); const at = pic(i - 1, before) || [540, 700]; c.restore(); zoom(c, at[0], at[1], 1 + k ** 2.6 * 7, () => pic(i - 1, before)) }
      const q = part(local, 0.42, 0.4); if (q > 0) { c.save(); c.globalAlpha = soft(q); zoom(c, 540, 960, mix(1.35, 1, out(part(local, 0.42, 0.9))), now); c.restore() } wait = 0.75
    } else if (outB && last) { if (local < 0.6) whip(c, local / 0.6, () => pic(i - 1, before), now); else now() }
    else if (outB) { // and out again at the back
      const k = part(local, 0, 0.6); if (k < 1) zoom(c, 540, 620, 1 + k ** 2.6 * 5, () => pic(i - 1, before))
      const q = part(local, 0.4, 0.35); if (q > 0) { c.save(); c.globalAlpha = soft(q); const e = out(part(local, 0.4, 1)); if (e < 1) zoom(c, 540, 700, mix(3.6, 1, e), now); else now(); c.restore() } wait = 0.9
    } else if (local < 0.5 && s.look && !last) { whip(c, local / 0.5, () => pic(i - 1, before), now, s.turn || 1); wait = 0.5
    } else if (local < 0.4) { pic(i - 1, before); c.save(); c.globalAlpha = soft(local / 0.4); now(); c.restore() } else now()
    words(c, a, D + 9, 1 - part(local, 0, 0.22))
  }
  if (!last) words(c, s, local - wait)
}
