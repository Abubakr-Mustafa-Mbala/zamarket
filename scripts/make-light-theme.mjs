// Builds src/light-theme.css from the dark stylesheets.
//
// Every colour in the shop's styles is turned into its light-mode partner:
// dark surfaces become white and soft greys, light text becomes near-black,
// the purple accent becomes a deeper purple that reads on white. Pairs stay
// readable because both sides of each pair are turned together.
//
// The light rules only apply under html[data-theme="light"], which the shop
// sets when a visitor picks light mode. The admin side never sets it.
//
// Run after changing any shop stylesheet:  node scripts/make-light-theme.mjs
// (a test fails if src/light-theme.css is out of date).
import postcss from 'postcss'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const SOURCES = [
  'src/styles.css', 'src/premium.css', 'src/refinements.css', 'src/giveaway-premium.css',
  'src/journal-editorial.css', 'src/journal-v2.css', 'src/lunch.css', 'src/motors.css',
  'src/affiliate-program.css', 'src/components/storefront/VendorStorefront.css', 'src/clean.css',
]
const SCOPE = 'html[data-theme="light"]'

// Rules that sit on top of photos keep their dark shade and white text.
export const ON_PHOTO = /(zsv-hero|zsv-shot|oc-save|vx-card-heart|auth-photo|home-hero|shade|overlay|scrim|featured-hero|lunch-promo|fh-body|vhero|pv-|photo-viewer|lightbox|zoom|oc-badge|vx-card-count|vx-card-sold|gallery-count|tap-to|hl-stage|receipt|qr|poster|thumb|video|cover-text|on-photo)/i
const COLOR_PROPS = /^(color|background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline|outline-color|box-shadow|text-shadow|fill|stroke|caret-color|accent-color|text-decoration-color|column-rule|--.*)$/i

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b)
  let h = 0, s = 0
  const l = (max + min) / 2
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4
    h /= 6
  }
  return [h, s, l]
}
function hslToRgb(h, s, l) {
  if (s === 0) return [l, l, l].map((v) => Math.round(v * 255))
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q
  const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p }
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255))
}
const hex = ([r, g, b]) => '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')

// The heart of it: one colour in, its light-mode partner out.
export function flip([r, g, b], prop = 'background') {
  const [h, s, l] = rgbToHsl(r, g, b)
  // Many rules are leftovers from an older light theme that the dark styles
  // override. Their dark text and white boxes are already right for light
  // mode, so neutrals are only ever moved towards light-mode: text towards
  // dark, surfaces and lines towards light.
  const isText = /^(color|fill|stroke|caret-color|text-decoration-color|-webkit-text-fill-color)$/i.test(prop)
  const vivid = s > 0.35 && l > 0.2 && l < 0.9
  const purpleish = h > 0.66 && h < 0.95
  if (vivid && purpleish && !isText && l > 0.8 && !prop.startsWith('--')) {
    // Pale lilac boxes and pills read as pink on white: plain light grey instead.
    return hslToRgb(h, 0.06, 0.93)
  }
  if (vivid) {
    // Accents (purple, green, red, amber): keep the hue, darken so they read on white.
    // Light mode is black and white like the big clothing stores: the purple
    // accent becomes near-black (buttons, links, prices). Purple stays only in
    // the logo and the cart count. Other accents (green, red, amber) keep
    // their hue so their meaning stays.
    const isPurple = h > 0.66 && h < 0.84
    if (isPurple) return [20, 20, 22]
    return hslToRgb(h, clamp(s, 0, 0.7), clamp(1 - l, 0.3, 0.42))
  }
  // Neutrals: mirror the lightness. Dark surfaces become white and soft greys,
  // light text becomes near-black. Purple tint is mostly dropped.
  // Theme tokens are defined cleanly for dark mode, so they are mirrored.
  const isToken = prop.startsWith('--')
  if (!isToken && isText && l < 0.5) return hslToRgb(h, Math.min(s, 0.12), clamp(l, 0.08, 0.3))
  if (!isToken && !isText && l >= 0.75) return hslToRgb(h, Math.min(s, 0.08), l)
  let l2
  if (l < 0.5) l2 = clamp(1.03 - l * 0.7, 0.86, 1)
  else l2 = clamp(1 - l, 0.08, 0.45)
  const s2 = Math.min(s, l < 0.5 ? 0.08 : 0.12)
  return hslToRgb(h, s2, l2)
}

const NAMED = { white: [255, 255, 255], black: [0, 0, 0] }
function parseHex(x) {
  x = x.slice(1)
  if (x.length === 3 || x.length === 4) x = x.split('').map((c) => c + c).join('')
  const a = x.length === 8 ? parseInt(x.slice(6), 16) / 255 : null
  return { rgb: [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16)), a }
}

export function flipValue(value, prop) {
  const shadow = /shadow/i.test(prop)
  let changed = false
  let out = value.replace(/#[0-9a-fA-F]{3,8}\b|rgba?\(\s*[\d.]+\s*,\s*[\d.]+\s*,\s*[\d.]+\s*(?:,\s*[\d.]+%?\s*)?\)|(?<![-\w])(white|black)(?![-\w])/g, (m) => {
    let rgb, a = null
    if (m.startsWith('#')) {
      if (![4, 5, 7, 9].includes(m.length)) return m
      ;({ rgb, a } = parseHex(m))
    } else if (m.startsWith('rgb')) {
      const n = m.match(/[\d.]+%?/g).map((v) => v.endsWith('%') ? parseFloat(v) / 100 : Number(v))
      rgb = n.slice(0, 3); a = n.length > 3 ? n[3] : null
    } else {
      // "white"/"black" only as a colour, never inside a word or a property name
      rgb = NAMED[m.toLowerCase()]
    }
    changed = true
    if (shadow && a !== null) {
      // Shadows stay dark but much softer on a white page.
      const [, , l] = rgbToHsl(...rgb)
      if (l < 0.3) return `rgba(20,20,30,${(a * 0.35).toFixed(3)})`
    }
    // See-through purple washes turn lilac or pink on white. On light mode
    // they become a plain grey wash instead.
    if (!shadow && a !== null && a < 0.6 && !/^(color|fill|stroke)$/i.test(prop)) {
      const [h, s] = rgbToHsl(...rgb)
      if (s > 0.25 && h > 0.66 && h < 0.95) return `rgba(20,20,30,${Math.max(0.04, a * 0.5).toFixed(3)})`
    }
    const f = flip(rgb, prop)
    if (a !== null && a < 1) return `rgba(${f[0]},${f[1]},${f[2]},${+a.toFixed(3)})`
    return hex(f)
  })
  return changed ? out : null
}

// When a rule sets both a background and a text colour, the text is chosen
// again against the new background, so a white label on a purple button
// never turns into a dark label on a deep purple one.
const lum = ([r, g, b]) => {
  const c = [r, g, b].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05) }
function firstColor(v) {
  const m = v.match(/#[0-9a-fA-F]{6}\b|rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+))?\s*\)/)
  if (!m) return null
  if (m[0].startsWith('#')) return parseHex(m[0]).rgb
  if (m[4] !== undefined && Number(m[4]) < 0.6) return null
  return [m[1], m[2], m[3]].map(Number)
}
export function fixContrast(decls) {
  const bg = decls.find((d) => /^background(-color)?$/.test(d.prop) && !/gradient|url\(/.test(d.value))
  const fg = decls.find((d) => d.prop === 'color')
  if (!bg || !fg) return
  const b = firstColor(bg.value), f = firstColor(fg.value)
  if (!b || !f || contrast(b, f) >= 4.5) return
  fg.value = contrast(b, [255, 255, 255]) >= contrast(b, [20, 20, 24]) ? '#ffffff' : '#141418'
}

function scopeSelector(sel) {
  return sel.split(',').map((s) => {
    s = s.trim()
    if (!s) return s
    if (/^(:root|html)\b/.test(s)) return s.replace(/^(:root|html)/, SCOPE)
    return `${SCOPE} ${s}`
  }).join(', ')
}

export function buildLight(read = (p) => readFileSync(p, 'utf8')) {
  const out = postcss.root()
  for (const file of SOURCES) {
    let css
    try { css = read(file) } catch { continue }
    const root = postcss.parse(css, { from: file })
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes/i.test(rule.parent.name)) return
      if (ON_PHOTO.test(rule.selector)) return
      const decls = []
      rule.each((d) => {
        if (d.type !== 'decl' || !COLOR_PROPS.test(d.prop)) return
        const v = flipValue(d.value, d.prop)
        if (v !== null) decls.push(postcss.decl({ prop: d.prop, value: v, important: d.important }))
      })
      if (!decls.length) return
      fixContrast(decls)
      const r = postcss.rule({ selector: scopeSelector(rule.selector) })
      decls.forEach((d) => r.append(d))
      // keep @media / @supports wrappers
      let node = r, p = rule.parent
      while (p && p.type === 'atrule') {
        if (/keyframes/i.test(p.name)) return
        const at = postcss.atRule({ name: p.name, params: p.params }); at.append(node); node = at; p = p.parent
      }
      out.append(node)
    })
  }
  return '/* Generated by scripts/make-light-theme.mjs. Do not edit by hand. */\n' +
    out.toString().replace(/\n{3,}/g, '\n\n') + '\n' + readFileSync(new URL('./light-theme-extra.css', import.meta.url), 'utf8')
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync('src/light-theme.css', buildLight())
  console.log('src/light-theme.css written')
}
