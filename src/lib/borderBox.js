// Older uploads were squared onto a plain background, leaving bands down the
// sides. Find a flat border (the same colour along a whole edge) and cut it.
export function borderBox(data, w, h, tol = 14) {
  const at = (x, y) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2]] }
  const ref = at(0, 0)
  const same = (p) => Math.abs(p[0] - ref[0]) <= tol && Math.abs(p[1] - ref[1]) <= tol && Math.abs(p[2] - ref[2]) <= tol
  const rowFlat = (y) => { let bad = 0; for (let x = 0; x < w; x += 2) if (!same(at(x, y))) bad++; return bad <= w * 0.01 }
  const colFlat = (x) => { let bad = 0; for (let y = 0; y < h; y += 2) if (!same(at(x, y))) bad++; return bad <= h * 0.01 }
  let top = 0, bottom = h - 1, left = 0, right = w - 1
  while (top < bottom && rowFlat(top)) top++
  while (bottom > top && rowFlat(bottom)) bottom--
  while (left < right && colFlat(left)) left++
  while (right > left && colFlat(right)) right--
  const cw = right - left + 1, ch = bottom - top + 1
  // Nothing worth cutting, or the "border" is most of the picture: leave it.
  if (cw * ch > w * h * 0.97 || cw < w * 0.3 || ch < h * 0.3) return null
  return { x: left, y: top, w: cw, h: ch }
}

