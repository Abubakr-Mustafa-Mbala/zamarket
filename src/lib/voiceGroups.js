// Split the lines into groups of at most 6 lines and 1,800 letters each.
export function voiceGroups(lines, maxLines = 6, maxChars = 1800) {
  const out = []
  let from = 0, chars = 0
  lines.forEach((t, i) => {
    const n = Math.min(String(t || '').length, 320) + 1
    if (i > from && (i - from >= maxLines || chars + n > maxChars)) { out.push([from, i]); from = i; chars = 0 }
    chars += n
  })
  if (lines.length) out.push([from, lines.length])
  return out
}
