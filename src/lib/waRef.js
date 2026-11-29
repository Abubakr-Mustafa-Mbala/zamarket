// When a buyer messages ZaMarket on WhatsApp after arriving through an
// affiliate's link, the message carries that affiliate's code on its own line
// ("Ref: ann"), so the team can see who sent the buyer and credit them.
export function withRef(text, code) {
  const c = String(code || '').trim()
  const t = String(text || '').trim()
  if (!c || !/^[a-z0-9-]{2,40}$/i.test(c)) return t
  return `${t}${t ? '\n\n' : ''}Ref: ${c}`
}
// The ref of a WhatsApp message, as the team reads it.
export function refIn(message) {
  const m = String(message || '').match(/(?:^|\n)\s*Ref:\s*([a-z0-9-]{2,40})\s*$/im)
  return m ? m[1].toLowerCase() : ''
}
