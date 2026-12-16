// The written agreements for "Order ahead" (salam) and "We buy it for you"
// (wakala). The database writes the final, frozen agreement when the price is
// paid (agreement_terms in SQL 79); this is the same wording shown at checkout
// before the buyer agrees, with the dates still to be fixed.
import { money } from './format.js'
import { itemCost } from './madeToOrder.js'

const days = (n) => (n % 7 === 0 && n >= 7 ? `${n / 7} week${n === 7 ? '' : 's'}` : `${n} day${n === 1 ? '' : 's'}`)

export const AGREEMENT_TITLE = {
  salam: 'Order ahead agreement (salam)',
  wakala: 'We-buy-it-for-you agreement (wakala)',
}

export function agreementPreview(line) {
  const seller = line.vendor_name || 'the seller'
  const qty = Number(line.qty || line.quantity || 1)
  if (line.fulfilment === 'salam') {
    const n = Number(line.salam_days) || 0
    return [
      `What is sold: ${qty} × ${String(line.name || '').trim()}, matching exactly this description: ${String(line.salam_spec || '').trim().replace(/[.\s]+$/, '')}. The seller owes an item of this description, not one particular unit.`,
      `Price: ${money((Number(line.price) || 0) * qty)}, paid in full when ZaMarket confirms your order; the agreement is made when you pay. ZaMarket, the marketplace, receives it for ${seller} and keeps its agreed share for its services; the rest goes to the seller.`,
      `ZaMarket delivers the item to the address you give below within ${n ? days(n) : 'the agreed time'} of the day you pay, and oversees this agreement until then: it stays in contact with ${seller}, collects the item, and checks that it matches the description before delivering it. Delivery is included in the price; nothing more is charged for it.`,
      `${seller} must have an item matching the description ready for ZaMarket in time, even if their supplier fails them. An item that does not match is not delivered unless you accept it.`,
      'If it is not delivered by the date, you choose: to wait, or to cancel all or part of the order and receive back the full price paid for what was not delivered. There is no penalty, interest or extra charge for lateness on either side.',
      `ZaMarket guarantees this refund to you, free of charge: it takes nothing for the guarantee, and recovers from ${seller} only the amount it refunded.`,
      'You may not resell the item before receiving it. Otherwise, the agreement can be cancelled only if both sides agree, and then the full price is returned.',
      'Once you pay, this agreement is written down with the exact dates and emailed to you, as Allah instructs for a debt to a fixed term (al-Baqarah 2:282).',
    ]
  }
  if (line.fulfilment === 'wakala') {
    return [
      `You appoint ${seller} as your agent to buy ${qty} × ${String(line.name || '').trim()} for you.`,
      `Item money: ${money(itemCost(line) * qty)}. It is yours and is used only to buy the item. ZaMarket receives it with the fee for ${seller}.`,
      `Service fee: ${money((Number(line.wakala_fee) || 0) * qty)}, agreed now, for buying the item and bringing it to you. ${seller} shares it with ZaMarket as agreed between them.`,
      "You are shown the supplier's receipt. If the item costs less than the item money, the difference is returned to you.",
      'If the item costs more, the agent asks you first: you either pay the difference or receive all your money back. Nothing more is ever charged without your consent.',
      `ZaMarket collects the item from ${seller}, checks it is the item you asked for, and delivers it to you. Delivery is included in the fee; nothing more is charged for it.`,
      'Until the item is bought, you may cancel and receive all your money back.',
      `If money is owed back to you and the agent does not pay it, ZaMarket refunds you itself, free of charge, and recovers from ${seller} only the amount it refunded.`,
      'Once you pay, this agreement is written down and emailed to you (al-Baqarah 2:282).',
    ]
  }
  return []
}
