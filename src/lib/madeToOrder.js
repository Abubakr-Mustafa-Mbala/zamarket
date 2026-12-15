import { money } from './format.js'

// Made-to-order rules, mirrored from place_order() in schema.sql (the database has the final say).
export const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const pad = (x) => String(x).padStart(2, '0')
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d) }

export function daysText(days) {
  if (!days || !days.length || days.length === 7) return 'any day'
  const sorted = [...days].sort((a, b) => a - b)
  const run = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1)
  if (run && sorted.length > 2) return `${DAY_NAMES[sorted[0]]}–${DAY_NAMES[sorted[sorted.length - 1]]}`
  return sorted.map((d) => DAY_NAMES[d]).join(', ')
}

export function leadText(p) {
  const lead = Number(p.lead_time_days) || 0
  return lead === 0 ? 'Can be made the same day' : lead === 1 ? 'Order at least 1 day ahead' : `Order at least ${lead} days ahead`
}

// Rules across everything made-to-order in the cart
export function dateRules(lines) {
  const lead = Math.max(0, ...lines.map((l) => Number(l.lead_time_days) || 0))
  let allowed = [0, 1, 2, 3, 4, 5, 6]
  for (const l of lines) if (l.order_days && l.order_days.length) allowed = allowed.filter((d) => l.order_days.includes(d))
  const earliest = new Date(); earliest.setHours(0, 0, 0, 0); earliest.setDate(earliest.getDate() + lead)
  let first = null
  if (allowed.length) {
    const d = new Date(earliest)
    for (let k = 0; k < 14; k++) { if (allowed.includes(d.getDay())) { first = ymd(d); break } d.setDate(d.getDate() + 1) }
  }
  return { lead, allowed, min: ymd(earliest), first }
}

export function checkDate(value, rules) {
  if (!value) return 'Choose the date you need it'
  if (value < rules.min) return `The earliest date is ${parse(rules.min).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}`
  if (!rules.allowed.includes(parse(value).getDay())) return `Not available on ${parse(value).toLocaleDateString('en-GB', { weekday: 'long' })}s. Available ${daysText(rules.allowed)}.`
  return null
}

export const niceDate = (s) => (s ? parse(s).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }) : '')

export const LOCATION_TEXT = { at_customer: 'At your place', at_seller: "At the seller's place", online: 'Online' }

// Selling what is not in stock yet, in the three ways the Sheikh's ruling
// allows (the deposit pre-order is gone):
//   salam   "Order ahead": full price paid up front, exact description,
//           delivered by a definite date, the seller is bound to deliver.
//   wakala  "We buy it for you": the seller buys it as the customer's agent;
//           the item money is held in trust, the service fee is the earning.
//   request "Request this item": no money, no sale until it is in stock.
export const AHEAD = ['salam', 'wakala', 'request']
export const isAhead = (p) => AHEAD.includes(p?.fulfilment)
export const AHEAD_NAME = { salam: 'Order ahead', wakala: 'We buy it for you', request: 'On request' }

const days = (x) => (x % 7 === 0 && x >= 14 ? `${x / 7} weeks` : `${x} day${x === 1 ? '' : 's'}`)
const addDays = (n, from = new Date()) => { const d = new Date(from); d.setDate(d.getDate() + n); return d }
const longDate = (d) => d.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })

// "Friday 26 December": the date an order-ahead item arrives if paid today.
export function deliverByDate(p, from = new Date()) {
  const n = Number(p?.salam_days) || 0
  return n ? longDate(addDays(n, from)) : ''
}
export const itemCost = (p) => (Number(p?.wakala_cost) > 0 ? Number(p.wakala_cost) : Math.max(0, (Number(p?.price) || 0) - (Number(p?.wakala_fee) || 0)))

export function aheadShort(p) {
  if (p?.fulfilment === 'salam') return Number(p.salam_days) ? `Order ahead · pay now, delivered within ${days(Number(p.salam_days))} of paying` : 'Order ahead · pay now, delivered by a fixed date'
  if (p?.fulfilment === 'wakala') return Number(p.wakala_fee) >= 0 && Number(p.price) > 0 ? `We buy it for you · item ${money(itemCost(p))} + fee ${money(Number(p.wakala_fee) || 0)}` : 'We buy it for you'
  if (p?.fulfilment === 'request') return 'On request · not in stock yet'
  return ''
}

export function aheadText(p) {
  if (p?.fulfilment === 'salam') {
    const when = deliverByDate(p)
    return [
      'Order ahead: the seller does not have it in stock yet and supplies it to you.',
      'You pay the full price when you order. No deposit.',
      when ? `Pay today and it is delivered by ${when}. The date is fixed on your receipt when you pay.` : '',
      'The seller is bound to deliver exactly what is described, even if their supplier fails. If they cannot, you choose to wait or get all your money back.',
    ].filter(Boolean).join(' ')
  }
  if (p?.fulfilment === 'wakala') {
    const fee = Number(p.wakala_fee) || 0
    return [
      'We buy it for you: the seller buys this item on your behalf, as your agent.',
      `The item money (${money(itemCost(p))}) is yours, used only to buy it. The service fee is ${money(fee)}, for buying it and bringing it to you.`,
      'If the item costs less, you get the difference back. You see the supplier\'s receipt.',
    ].join(' ')
  }
  if (p?.fulfilment === 'request') return 'Not in stock yet. Tap "Request this item": you pay nothing and nothing is sold. The seller tells you when it arrives, and you decide then.'
  return ''
}

// The same facts as short lines, for the buy box and the checkout.
export function aheadPoints(p) {
  if (p?.fulfilment === 'salam') {
    const when = deliverByDate(p)
    return [
      'Pay the full price when you order. No deposit.',
      when ? `Delivered by ${when} if you pay today.` : 'Delivered by a fixed date, set when you pay.',
      'Exactly as described, or your money back in full, guaranteed by ZaMarket.',
      'Written agreement emailed to you as a PDF.',
    ]
  }
  if (p?.fulfilment === 'wakala') {
    return [
      `Item money ${money(itemCost(p))}: yours, used only to buy it.`,
      `Service fee ${money(Number(p.wakala_fee) || 0)}: for buying it and bringing it to you.`,
      'You see the receipt. If it costs less, you get the difference back.',
      'Written agreement emailed to you as a PDF.',
    ]
  }
  if (p?.fulfilment === 'request') return ['Request it: you pay nothing and nothing is sold.', 'The seller tells you when it arrives, and you decide then.']
  return []
}

// What a video says about it: one clear scene, a line for the caption and the
// call to action. No dates (a video is watched for weeks), only "within N days
// of paying", and real amounts from the listing.
export function aheadVideo(p) {
  if (p?.fulfilment === 'salam') {
    const n = Number(p.salam_days) || 0
    const within = n ? `within ${days(n)} of paying` : 'by a fixed date'
    return {
      kicker: 'Order ahead', line: n ? `Pay now. Delivered within ${days(n)}` : 'Pay now. Delivered by a fixed date',
      sub: 'Exactly as described, or all your money back',
      say: `Not in stock yet, so order it ahead. Pay the full price now, and it is delivered ${within}, exactly as described, or you get all your money back.`,
      caption: [`Order ahead: pay the full price now, delivered ${within}`, 'ZaMarket checks it and delivers it to you', 'Not delivered on time? All your money back, guaranteed by ZaMarket', 'Written agreement emailed to you as a PDF'],
      cta: 'Order it ahead on ZaMarket',
      scenes: [
        { type: 'msteps', kicker: 'How order ahead works', line: 'Three steps', items: [['Pay the full price', 'No deposit, no interest, no extras'], ['ZaMarket checks it', 'Collected from the seller, matched'], ['Delivered to you', n ? `Within ${days(n)} of paying` : 'By the date in your agreement']],
          say: 'Here is how it works. No deposit and no interest. ZaMarket collects it from the seller, checks it matches the description, and delivers it to you.' },
        { type: 'agreement', kind: 'salam', kicker: 'In writing', line: 'A written agreement', seller: p.vendor_name || 'The seller', item: p.name || '', price: money(Number(p.price) || 0, { whole: true }), when: n ? `Within ${days(n)}` : 'By a fixed date',
          say: 'And it is all in writing. The seller signs the agreement when they list it, you agree at checkout, and it is emailed to you as a PDF. If it is not delivered on time, you wait or get all your money back, guaranteed by ZaMarket, free of charge. Scan the code on it to check it is genuine.' },
      ],
    }
  }
  if (p?.fulfilment === 'wakala') {
    const cost = money(itemCost(p), { whole: true })
    const fee = money(Number(p.wakala_fee) || 0, { whole: true })
    return {
      kicker: 'We buy it for you', line: `Item ${cost} + service fee ${fee}`,
      sub: 'You see the receipt. Costs less? You get the difference',
      say: `We buy it for you. You pay the item cost, ${cost}, plus a service fee of ${fee}, and it is brought to you. You see the receipt, and if it costs less, you get the difference back.`,
      caption: [`We buy it for you: item ${cost} + service fee ${fee}, delivered`, 'You see the receipt. If it costs less, you get the difference back', 'ZaMarket checks it and delivers it to you', 'Written agreement emailed to you as a PDF'],
      cta: 'Ask us to buy it for you',
      scenes: [
        { type: 'msteps', kicker: 'How it works', line: 'Three steps', items: [['Pay item + fee', `${cost} + ${fee}`], ['We buy it for you', 'You see the receipt'], ['Delivered to you', 'Checked by ZaMarket first']],
          say: 'Here is how it works. It is bought for you, ZaMarket checks it is the item you asked for, and delivers it to you.' },
        { type: 'agreement', kind: 'wakala', kicker: 'In writing', line: 'A written agreement', seller: p.vendor_name || 'The seller', item: p.name || '', cost, fee,
          say: 'And it is all in writing. The agreement is emailed to you as a PDF. The item money is yours, used only to buy it. If it is not bought, you get all your money back, guaranteed by ZaMarket, free of charge. Scan the code on it to check it is genuine.' },
      ],
    }
  }
  if (p?.fulfilment === 'request') {
    return {
      kicker: 'On request', line: 'Not in stock yet', sub: 'Request it free. We tell you when it arrives',
      say: 'It is not in stock yet. Request it for free and pay nothing now. We tell you on WhatsApp when it arrives, and you decide then.',
      caption: ['Not in stock yet: request it free on ZaMarket', 'Pay nothing now. We tell you on WhatsApp when it arrives'],
      cta: 'Request it free on ZaMarket',
    }
  }
  return null
}

// Kept for older callers: the deposit pre-order no longer exists.
export const preorderWait = () => ''
export const preorderShort = aheadShort
export const preorderText = aheadText

export function howText(p) {
  if (isAhead(p)) return aheadText(p)
  if (p.fulfilment === 'service') {
    const lead = Number(p.lead_time_days) || 0
    return [p.duration_text, LOCATION_TEXT[p.service_location], lead ? `Book ${lead} day${lead > 1 ? 's' : ''} ahead` : 'Book for today or later', `Available ${daysText(p.order_days)}`].filter(Boolean).join('. ')
  }
  if (p.fulfilment === 'made_to_order') return `Made to order. ${leadText(p)}. Available ${daysText(p.order_days)}`
  return null
}
