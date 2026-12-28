// Every rule that moves money, in plain words, with the live numbers from
// Settings. If a rule can create a payment it must be in this list.
import { money, n } from './format'
export const BONUS_WHY = { first_sale: 'First-sale bonus', repeat_customer: 'Customer came back', vendor_referral: 'Sent us a customer' }
export function moneyRules(s = {}) {
  const on = (v) => n(v) > 0
  return [
    ['seller', 'Sellers', 'The seller gets exactly the price they asked for. Nothing is taken from it.'],
    ['zamarket', 'ZaMarket', `The shop price is the seller's price plus room for everyone below, with about ${n(s.marketplace_fee_pct)}% in it for ZaMarket${on(s.own_audience_fee_pct) ? ` (${n(s.own_audience_fee_pct)}% when the buyer came from the seller's own shop link)` : ''}. What is left after everyone is paid is ours.`],
    ['affiliate', 'Affiliates', `Usually ${n(s.default_commission_pct) || n(s.commission_allowance_pct)}% of the price, ${n(s.lunch_affiliate_pct)}% on lunches, when they brought the buyer. Payable ${n(s.commission_grace_hours) || 24} hours after delivery. If no affiliate brought the buyer, that share goes to the delivery fund.`],
    ...(on(s.first_sale_bonus) ? [['bonus', 'First-sale bonus', `${money(s.first_sale_bonus)} to the affiliate who makes the first affiliate sale of a product. It is paid once for each product, out of ZaMarket's part.`]] : []),
    ...(on(s.affiliate_repeat_bonus) ? [['bonus', 'Customer comes back', `${money(s.affiliate_repeat_bonus)} to the affiliate when a customer they brought orders again without their link.`]] : []),
    ...(on(s.vendor_referral_pct) ? [['bonus', 'Seller sends us a buyer', `${n(s.vendor_referral_pct)}% to the seller when a buyer they sent buys from someone else.`]] : []),
    ...(on(s.referral_reward) ? [['friend', 'Customer brings a friend', `${money(s.referral_reward)} to the customer after the friend's first order.`]] : []),
    ['affiliate', 'Giveaway friends', 'Someone who shared a giveaway link earns the affiliate share when a friend they brought orders, if no affiliate did.'],
    ['manager', 'Manager', `${n(s.manager_direct_goods_pct)}% of the sale when we sold it ourselves (it comes from the delivery fund), or ${n(s.manager_affiliate_share_pct)}% of ZaMarket's part when an affiliate brought the buyer.${on(s.manager_car_direct_pct) ? ` On a car we sold ourselves, ${n(s.manager_car_direct_pct)}% of our commission.` : ''} Salary and data are separate.`],
    ['fund', 'Delivery fund', `About ${n(s.delivery_fund_pct)}% is put aside on each item, from ${money(s.delivery_fund_min)} to ${money(s.delivery_fund_max)}, to pay for fuel and trips. If you do not record what a trip cost, ${money(s.assumed_delivery_cost)} is counted.`],
  ]
}
