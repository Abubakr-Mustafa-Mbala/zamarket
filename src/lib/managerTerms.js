// The Marketing Manager's work agreement: the words they tick on the signing
// screen and the words printed in their PDF come from here, so the two never
// differ. Rates come from settings (manager_*), so what is signed is what the
// pay screen calculates.
//
// Written to be halal as well as clear: the salary, allowance and every share
// are known in advance (a wage must be known), shares are a fixed percentage of
// known prices and fees, nothing is ever taken from the salary, and no gifts or
// commissions are taken from sellers or buyers. The work is written out in full
// so both sides know exactly what the job is, and what it is not.

export const MANAGER_DEFAULTS = {
  direct_goods_pct: 3, // of the selling price (before the delivery part), when no affiliate brought the buyer
  affiliate_share_pct: 15, // of the fee ZaMarket keeps on that sale, when an affiliate brought the buyer
  car_direct_pct: 40, // of the car owner's fee, when no affiliate brought the buyer
  pay_day: 5, // salary for each month is paid on this day of the next month
}

export const DAYS_OFF = ['Sunday', 'Saturday', 'Friday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday']

const k = (n) => 'K' + Math.round(Number(n) || 0).toLocaleString('en-US')
const nth = (d) => d + (d % 10 === 1 && d !== 11 ? 'st' : d % 10 === 2 && d !== 12 ? 'nd' : d % 10 === 3 && d !== 13 ? 'rd' : 'th')
export const payDayText = (r = MANAGER_DEFAULTS) => `On the ${nth(r.pay_day)} of each month`
export const allowanceText = (weekly) => (weekly ? 'Split into 4 weekly parts' : 'At the start of each month')

// The examples use real numbers from the marketplace: the K2,070 blender
// (K2,000 before the delivery part; ZaMarket's fee K200) and a K450,000 car
// whose owner pays a 2.5% fee (K11,250; ZaMarket keeps 30% when an affiliate
// sold it).
export function managerRates(r = MANAGER_DEFAULTS) {
  const goodsBase = 2000, ourFee = 200, carFee = 11250, carOurs = carFee * 0.3
  return [
    { when: 'Came through our own marketing (no affiliate): goods, food, Order ahead, We buy it for you', share: r.direct_goods_pct + '% of the selling price', example: k(goodsBase * r.direct_goods_pct / 100) + ' on a K2,070 blender' },
    { when: 'Was brought by an affiliate (any kind of sale, cars included)', share: r.affiliate_share_pct + '% of the fee ZaMarket keeps', example: k(ourFee * r.affiliate_share_pct / 100) + ' on the blender, ' + k(carOurs * r.affiliate_share_pct / 100) + ' on a K450,000 car' },
    { when: 'Is a car sold through our own marketing (no affiliate)', share: r.car_direct_pct + "% of the car owner's fee", example: k(carFee * r.car_direct_pct / 100) + ' on a K450,000 car' },
  ]
}

// e: { day_off, data_allowance, allowance_weekly }
export function managerSections(e = {}, r = MANAGER_DEFAULTS) {
  const off = e.day_off
  return [
    { title: 'Your work', items: [
      'Social pages: run ZaMarket\'s Facebook, Instagram, TikTok and WhatsApp (Status and the business number). Post every working day, and reply to comments and messages the same day.',
      'Content: make videos and posters with ZaMarket\'s Video Maker and Creative Studio, follow the content plan, and write short guides for the blog when asked.',
      'Cars: post the cars for sale, answer questions about them, and pass serious buyers to Abubakr for viewings and the sale.',
      'Buyers: answer shoppers\' questions on the site, and call or message every buyer request, lead and follow-up in your workspace on the day it is due.',
      'Orders: check for new orders through the day. If Abubakr has not confirmed one, call or WhatsApp him straight away. Abubakr arranges every delivery.',
      'Affiliates and sellers: contact everyone who applies, welcome every new affiliate and seller when they join, show them how ZaMarket works and help them with their first share or first listing, then keep in touch so they stay active.',
      'Listings: check that listings, prices shown and photos are complete and tidy, keep the front page fresh, and tell sellers what is missing.',
      'Adverts: run paid adverts only with a budget Abubakr has approved. Prices, discounts, delivery dates and payments are agreed by Abubakr only.',
      'Report: send Abubakr a short update at the end of each week: what was posted, who was contacted, and what sold.',
      'Anything outside this list is added only if we both agree to it in writing.',
    ] },
    { title: 'How you work', items: [
      'The work is remote and has no fixed hours. Plan your own day, but check your workspace morning, afternoon and evening, so that messages, orders and follow-ups are handled every working day.',
      (off ? 'Your day off each week is ' + off + ', as you chose when signing.' : 'Your day off each week is the day you choose when signing.') + ' It can be changed later if we both agree.',
      'You get paid leave, sick leave and public holidays as Zambian law provides. Tell Abubakr at least a week before taking leave, except when you are ill.',
    ] },
    { title: 'Videos and adverts', items: [
      'No music in any video, post or advert. A nasheed may be used only if it has no instruments or music.',
      'Never use the Quran in an advert or as background for selling.',
      'Make videos with ZaMarket\'s Video Maker where you can: it already follows these rules.',
    ] },
    { title: 'Your pay', items: [
      'Your salary for each month is paid by mobile money on the ' + nth(r.pay_day) + ' of the next month. A first or last month that is not full is paid for the days worked.',
      'Your data allowance of ' + k(e.data_allowance) + ' a month is paid ' + (e.allowance_weekly ? 'in 4 weekly parts' : 'at the start of each month') + ', for the internet you need for this work.',
      'On top of the salary you earn the shares in the table above. A share counts only for sales made from your start date, once the order is delivered and its 24-hour waiting time has passed (for a car, once the sale is complete and the owner has paid ZaMarket\'s fee).',
      'If a sale is cancelled, returned or refunded, its share is cancelled too. If it was already paid, it comes off your next shares. Nothing is ever taken from your salary.',
      'There is no share on sales by your own store, on things you buy yourself, or on a sale where you are also paid as an affiliate.',
      'Your workspace shows your salary, every share you have earned and what is ready. You can ask for ready shares at any time; anything you do not ask for is paid with your salary.',
      'Any deductions the law requires (such as NAPSA) are shown on your pay statement.',
    ] },
    { title: 'Your own store', items: [
      'You keep your seller account and may keep running your own store. Your store\'s sales and payouts stay separate from this work and follow the normal seller terms.',
    ] },
    { title: 'Trust', items: [
      'Everything is done halal: no interest (riba) of any kind, no false or exaggerated claims about a product, and nothing haram listed or advertised.',
      'Do not take gifts, money or commissions from sellers, buyers or anyone ZaMarket deals with. Your pay comes only from ZaMarket, as written here.',
      'Keep ZaMarket\'s information private, now and after you leave: seller prices, ZaMarket\'s fees, commissions, sales figures, and people\'s phone numbers.',
      'ZaMarket\'s pages, accounts, content and contacts stay with ZaMarket. When the work ends, hand back every login.',
    ] },
    { title: 'Changes to this agreement', items: [
      'This is how we start. As ZaMarket grows, ZaMarket may change, add to or remove parts of this agreement, including the work, the pay and the shares.',
      'You will be told in writing at least 7 days before a change starts. A change counts only from that date: it never touches salary, allowance or shares already earned.',
      'If you do not accept a change, either of us can end the agreement as below, and you are paid everything earned up to then.',
    ] },
    { title: 'If the work ends', items: [
      'Either of us can end this agreement at any time by telling the other in writing. Where possible, give 7 days so the work and logins can be handed over.',
      'When the work ends you are paid your salary to the last day worked, any leave owed and every share already earned. Your seller account stays as it is.',
      'If we disagree about anything, we will first sit down and settle it fairly between ourselves. Zambian law applies to this agreement.',
    ] },
  ]
}

export const MANAGER_CLOSING = 'We ask Allah to put barakah in this work and to make it good for both of us. I am pleased to work with you, and I look forward to building ZaMarket together.'

export const MANAGER_TICKS = [
  'I have read the whole agreement and I understand it',
  'I understand my salary, allowance and shares of sales',
  'I will keep ZaMarket\'s information private',
  'I will keep every video free of music and never use the Quran in adverts',
  'I will follow the halal rules and report every new order',
  'I understand this agreement may change, and that I will be told in writing first',
]

// A one-look summary of the work, printed after the signatures.
export const MANAGER_GLANCE = [
  { label: 'Every working day', lines: ['Check new orders morning, afternoon and evening', 'Reply to messages and comments the same day', 'Post on the pages (videos, cars, products)', 'Contact everyone due in your workspace', 'Answer shoppers\' questions on the site'] },
  { label: 'Every week', lines: ['Welcome and help new affiliates and sellers', 'Check listings, photos and the front page', 'Send Abubakr the weekly update', 'Plan next week\'s content'] },
  { label: 'Remember', lines: ['No music; nasheed only without instruments', 'No Quran in adverts', 'Prices and discounts: Abubakr only', 'Pay: 5th of each month', 'Questions: WhatsApp 096 189 0260'] },
]
