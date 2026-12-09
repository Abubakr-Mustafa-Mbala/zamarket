// The same caption, fitted to where it is posted. Facebook and WhatsApp make
// links tappable, so the full link stays. TikTok and Instagram do not, so the
// link becomes "Link in bio" plus the short address people can type.
const URL = /https?:\/\/\S+|\bzamarket\.shop\/\S+/gi
export function forBioApps(caption) {
  const text = String(caption || '')
  if (!URL.test(text)) return `${text.trim()}\n\n🔗 Link in bio · zamarket.shop`.trim()
  URL.lastIndex = 0
  // A line that was only there for the link ("See it: …") goes.
  const lines = text.split('\n').map((l) => { URL.lastIndex = 0; if (!URL.test(l)) return l; URL.lastIndex = 0; const rest = l.replace(URL, '').replace(/[:\-–·\s]+$/, '').trim(); return rest.length > 20 ? rest : '' })
  const kept = lines.filter((l, i) => l || (i > 0 && lines[i - 1]))
  return `${kept.join('\n').trim()}\n\n🔗 Link in bio · zamarket.shop`
}
