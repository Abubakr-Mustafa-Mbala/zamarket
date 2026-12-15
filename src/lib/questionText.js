// The words that carry an answer back to the person who asked. No React here,
// so the email function on the server uses exactly the same text.
export const SITE = 'https://zamarket.shop'
export const questionUrl = (slug) => `${SITE}/questions/${slug}`

const firstName = (n) => String(n || '').trim().split(/\s+/)[0] || ''

// Written so the person recognises it at once: who we are, that they asked,
// the reference, their question, then the answer.
export function answerMessage(q, { channel = 'whatsapp' } = {}) {
  const hi = `Hi${firstName(q.name) ? ` ${firstName(q.name)}` : ''},`
  const lines = [
    hi,
    '',
    `This is ZaMarket. You asked us a question on zamarket.shop (reference ${q.ref}):`,
    '',
    `"${q.asked}"`,
    '',
    'Our answer:',
    q.answer || '',
  ]
  if (q.video_url) lines.push('', `We also answered it in a video: ${q.video_url}`)
  if (q.status === 'published' && q.slug) lines.push('', `You can read it here too: ${questionUrl(q.slug)}`)
  lines.push('', channel === 'email' ? 'If you have another question, just reply to this email.' : 'If you have another question, just reply here.', '', 'ZaMarket')
  return lines.join('\n')
}

export function waLink(phone, text) {
  let n = String(phone || '').replace(/[^0-9]/g, '')
  if (n.startsWith('0')) n = `260${n.slice(1)}`
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`
}

// A text message opens the phone's messages app with the answer filled in.
// On a computer that may do nothing, so the answer is copied as well.
export function smsLink(phone, text) {
  let n = String(phone || '').replace(/[^0-9]/g, '')
  if (n.startsWith('0')) n = `260${n.slice(1)}`
  return `sms:+${n}?body=${encodeURIComponent(text)}`
}
