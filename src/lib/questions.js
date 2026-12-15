// Questions and answers: shared words, the "what is this question about"
// context a page can set, and the messages that carry an answer back.
import { useSyncExternalStore } from 'react'

export const TOPICS = [
  ['general', 'General'],
  ['ordering', 'Ordering'],
  ['delivery', 'Delivery'],
  ['payment', 'Payment'],
  ['cars', 'Cars'],
  ['food', 'Food & lunch'],
  ['sellers', 'Selling on ZaMarket'],
  ['returns', 'Returns & refunds'],
  ['product', 'About a product'],
]
export const topicName = (k) => (TOPICS.find(([v]) => v === k) || [k, 'General'])[1]

// The product page says which product is open, so a question asked there is
// about that product without the shopper having to explain.
let context = null
const listeners = new Set()
export function setAskContext(next) {
  context = next
  listeners.forEach((l) => l())
}
export function useAskContext() {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l) }, () => context, () => null)
}

// Any button on the site can open the ask panel.
export function openAsk(extra = {}) {
  window.dispatchEvent(new CustomEvent('zm-ask', { detail: extra }))
}

export { SITE, questionUrl, answerMessage, waLink, smsLink } from './questionText.js'
