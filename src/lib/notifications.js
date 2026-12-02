// Notifications: small helpers shared by the bell (and tested in Node).

// To-do items that are not the founder's work: a seller asking for an ad is
// handled on the Vendor requests page, not from the bell.
export const TODO_HIDDEN = new Set(['ad_requests'])

const pad = (n) => String(n).padStart(2, '0')
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// "Just now", "12 min ago", "Today 08:42", "Yesterday 17:05", "Mon 14:10", "3 Nov 09:00", "3 Nov 2025"
export function whenText(iso, now = new Date()) {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const mins = Math.floor((now - d) / 60000)
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins} min ago`
  const day0 = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const dday = new Date(d.getFullYear(), d.getMonth(), d.getDate())
  const days = Math.round((day0 - dday) / 864e5)
  if (days === 0) return `Today ${hm}`
  if (days === 1) return `Yesterday ${hm}`
  if (days < 7) return `${DAYS[d.getDay()]} ${hm}`
  if (d.getFullYear() === now.getFullYear()) return `${d.getDate()} ${MONTHS[d.getMonth()]} ${hm}`
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
}

export function exactTime(iso) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// The id a page should open, from ?open=<id>.
export const openParam = (search) => {
  const v = new URLSearchParams(search || '').get('open') || ''
  return /^[0-9a-f-]{36}$/i.test(v) ? v : ''
}
