// Builds src/work-theme.css: the admin, seller and marketing areas in plain
// black and grey, like the shop's dark mode. Every purple or blue-violet
// colour in the stylesheets is turned into a grey of the same weight, only
// inside the work area (.shell). Violet stays only on the main buttons.
//
// Run after changing any stylesheet:  node scripts/make-work-theme.mjs
// (a test fails if src/work-theme.css is out of date).
import postcss from 'postcss'
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { flipValue, fixContrast, ON_PHOTO } from './make-light-theme.mjs'

const SKIP = /receipt\.css$|light-theme\.css$|dark-shop\.css$|work-theme\.css$|shop-dark-auto\.css$/
export function sources(dir = 'src') {
  const out = []
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f)
    if (statSync(p).isDirectory()) out.push(...sources(p))
    else if (p.endsWith('.css') && !SKIP.test(p)) out.push(p)
  }
  return out
}

const PROPS = /^(--[\w-]+|color|background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline|outline-color|box-shadow|text-shadow|fill|stroke|accent-color|text-decoration-color)$/i
// The main buttons keep the brand violet; so do public-shop rules.
const KEEP = /\.office\b|\.shop\b|html\[data-theme|btn\.primary|\.primary\b|btn-primary|\.cta\b|\.buy\b|:root|^html\b|^body\b/i

const rgbToHsl = (r, g, b) => {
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
const hex2 = (v) => Math.round(v).toString(16).padStart(2, '0')

// Purple / indigo / violet and the blue-tinted near-blacks.
export function isViolet([r, g, b]) {
  const [h, s, l] = rgbToHsl(r, g, b)
  if (l < 0.04 || l > 0.97) return false
  return h > 0.6 && h < 0.92 && s > 0.12
}

// A grey for the same job: text stays light or soft, surfaces become the
// shop's greys, bright fills become a raised grey white text reads on.
export function toGrey([r, g, b, a], prop) {
  const [, , l] = rgbToHsl(r, g, b)
  if (prop.startsWith('--')) {
    // A colour variable: its role is guessed from its weight and name.
    if (a != null && a < 1) return a <= 0.35 ? `rgba(255,255,255,${Math.min(0.08, a).toFixed(2)})` : `rgba(99,99,102,${a})`
    if (l < 0.25) { const d = l < 0.1 ? 28 : l < 0.16 ? 36 : 44; return `#${hex2(d)}${hex2(d)}${hex2(d)}` }
    if (/line|border/i.test(prop)) return '#2c2c2e'
    if (/muted|sub/i.test(prop) && l > 0.4) return '#8e8e93'
    if (/text|ink|sub|muted|fg|label|-2$/i.test(prop) && l > 0.5) return l > 0.7 ? '#ebebeb' : '#a1a1a6'
    return '#636366'
  }
  const text = /^(color|fill|stroke|text-decoration-color)$/i.test(prop)
  let v
  if (text) v = l > 0.55 ? 235 : l > 0.35 ? 160 : 120
  else if (/border|outline/i.test(prop)) v = l > 0.5 ? 72 : l > 0.2 ? 58 : 44
  else if (/shadow/i.test(prop)) return a == null ? 'rgba(0,0,0,.45)' : `rgba(0,0,0,${Math.min(0.5, a)})`
  else v = l < 0.1 ? 28 : l < 0.2 ? 36 : l < 0.35 ? 44 : 58
  if (a != null && a < 1) {
    // Soft washes of violet over a dark page: a faint white instead.
    if (!text && a <= 0.35) return `rgba(255,255,255,${Math.min(0.08, a).toFixed(2)})`
    return `rgba(${v},${v},${v},${a})`
  }
  return `#${hex2(v)}${hex2(v)}${hex2(v)}`
}

const COLOR = /#([0-9a-f]{3,8})\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/gi
function parse(m) {
  if (m[1]) {
    let x = m[1]
    if (x.length === 3 || x.length === 4) x = x.split('').map((c) => c + c).join('')
    if (x.length !== 6 && x.length !== 8) return null
    const n = [0, 2, 4].map((i) => parseInt(x.slice(i, i + 2), 16))
    if (x.length === 8) n.push(parseInt(x.slice(6, 8), 16) / 255)
    return n
  }
  const n = [Number(m[2]), Number(m[3]), Number(m[4])]
  if (m[5] != null) n.push(m[5].endsWith('%') ? parseFloat(m[5]) / 100 : Number(m[5]))
  return n
}
export function neutral(value, prop) {
  let changed = false
  const out = value.replace(COLOR, (...m) => {
    const c = parse(m)
    if (!c || !isViolet(c)) return m[0]
    changed = true
    return toGrey(c, prop)
  })
  return changed ? out : null
}

export function buildWork(read = (p) => readFileSync(p, 'utf8')) {
  const rules = []
  const seen = new Set()
  for (const file of sources()) {
    const root = postcss.parse(read(file), { from: file })
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes/i.test(rule.parent.name)) return
      const sels = rule.selectors.filter((s) => !KEEP.test(s))
      if (!sels.length) return
      const decls = []
      // Gradient text (background clipped to the letters) is text, not a surface.
      let clipText = false
      rule.walkDecls((d) => { if (/background-clip$/i.test(d.prop) && /text/i.test(d.value)) clipText = true })
      rule.walkDecls((d) => {
        if (!PROPS.test(d.prop)) return
        const as = clipText && /^background/i.test(d.prop) ? 'color' : d.prop
        const v = neutral(d.value.replace(/\s*!important\s*$/i, ''), as)
        if (v) decls.push(`${d.prop}: ${v} !important`)
      })
      if (!decls.length) return
      const scoped = sels.map((s) => (s.startsWith('.shell') ? s : `.shell ${s}`)).join(', ')
      let text = `${scoped} { ${decls.join('; ')}; }`
      const at = rule.parent?.type === 'atrule' ? rule.parent : null
      if (at) text = `@${at.name} ${at.params} { ${text} }`
      if (!seen.has(text)) { seen.add(text); rules.push(text) }
    })
  }
  return `/* Made by scripts/make-work-theme.mjs: do not edit by hand. */\n${rules.join('\n')}\n${buildWorkLight(read)}`
}

// Light work areas (the founder's switch): a soft grey page with white
// boxes. Every colour is turned to its light partner, violet included.
const LIGHT = 'html[data-work="light"] .shell'
const LIGHT_KEEP = /\.shop\b|html\[data-theme|^html\b|^body\b/i
const LIGHT_PROPS = /^(--[\w-]+|color|background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline|outline-color|box-shadow|text-shadow|fill|stroke|accent-color|caret-color|text-decoration-color)$/i
// A box filled dark (often a gradient) needs light words on it.
const darkOf = (v) => {
  const m = String(v).match(/#([0-9a-f]{6})\b|rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+))?/i)
  if (!m) return false
  const c = m[1] ? [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16)) : [m[2], m[3], m[4]].map(Number)
  if (m[5] != null && Number(m[5]) < 0.6) return false
  return (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) < 80
}
function darkFillText(decls, rule) {
  const bg = decls.find((d) => /^background(-color|-image)?$/.test(d.prop) && !/url\(/.test(d.value))
  if (!bg || !darkOf(bg.value)) return
  if (/background-clip/.test(rule.toString())) return
  const fg = decls.find((d) => d.prop === 'color')
  if (fg) fg.value = '#ffffff'
  else decls.push({ prop: 'color', value: '#ffffff' })
}

export function buildWorkLight(read = (p) => readFileSync(p, 'utf8')) {
  const rules = []
  const tokens = []
  const seen = new Set()
  for (const file of sources()) {
    const root = postcss.parse(read(file), { from: file })
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes/i.test(rule.parent.name)) return
      if (ON_PHOTO.test(rule.selector)) return
      // The dark colour words (:root) become light ones inside the work area.
      if (rule.parent?.type === 'root' && /^:root$/.test(rule.selector.trim())) {
        rule.walkDecls((d) => { if (d.prop.startsWith('--')) { const v = flipValue(d.value, d.prop); if (v) tokens.push(`${d.prop}: ${v}`) } })
        return
      }
      const sels = rule.selectors.filter((x) => !LIGHT_KEEP.test(x) && !/^:root/.test(x))
      if (!sels.length) return
      const decls = []
      rule.walkDecls((d) => {
        if (!LIGHT_PROPS.test(d.prop)) return
        const v = flipValue(d.value.replace(/\s*!important\s*$/i, ''), d.prop)
        if (v) decls.push({ prop: d.prop, value: v })
      })
      if (!decls.length) return
      fixContrast(decls)
      darkFillText(decls, rule)
      const scoped = sels.map((x) => (/^\.shell(\s|$)/.test(x) ? `${LIGHT} ${x.replace(/^\.shell\s*/, '')}` : `${LIGHT} ${x}`).trim()).join(', ')
      let text = `${scoped} { ${decls.map((d) => `${d.prop}: ${d.value} !important`).join('; ')}; }`
      const at = rule.parent?.type === 'atrule' ? rule.parent : null
      if (at) text = `@${at.name} ${at.params} { ${text} }`
      if (!seen.has(text)) { seen.add(text); rules.push(text) }
    })
  }
  const head = `${LIGHT} { ${tokens.join('; ')}; }`
  return `${head}\n${rules.join('\n')}\n${readFileSync(new URL('./work-light-extra.css', import.meta.url), 'utf8')}`
}

// The shop in dark mode: old navy and violet boxes, borders and shadows
// become the approved greys. Text, prices and the main buttons are left alone.
const SHOP = 'html:not([data-theme="light"]) .shop'
const SHOP_PROPS = /^(background|background-color|background-image|border|border-(top|right|bottom|left)(-color)?|border-color|outline|outline-color|box-shadow)$/i
const SHOP_KEEP = /btn|button|primary|\.buy\b|buy-now|cta|cart-count|count\b|badge|price|money|logo|brand-mark|\.on\b|active|selected|checked|progress|bar-fill|dot|toggle|switch|work|shell|admin|vendor|html\[data-theme|:root|^html\b|^body\b|zsv-|store-themed|pv-nav|oc-save|vx-card-heart|shop-header|dept-strip|shop-utility|header-cart|theme-toggle|shop-search|footer|bottom-bar|cat-rail|sidenav|ln-/i
export function buildShopDark(read = (p) => readFileSync(p, 'utf8')) {
  const rules = []
  const seen = new Set()
  for (const file of sources()) {
    if (/admin|vendor|marketing|abm|growth|studio|command|work/i.test(file)) continue
    const root = postcss.parse(read(file), { from: file })
    root.walkRules((rule) => {
      if (rule.parent?.type === 'atrule' && /keyframes/i.test(rule.parent.name)) return
      const sels = rule.selectors.filter((x) => !SHOP_KEEP.test(x))
      if (!sels.length) return
      const decls = []
      rule.walkDecls((d) => {
        // Colour variables for surfaces, lines and text (never accents or prices).
        const isVar = d.prop.startsWith('--') && /bg|panel|surface|card|line|border|muted|text|ink|sub/i.test(d.prop) && !/accent|price|brand|primary|wa\b|wa-|ok\b|warn|cta|danger|error|success|^--j-|^--ln-/i.test(d.prop)
        if (!isVar && !SHOP_PROPS.test(d.prop)) return
        const v = neutral(d.value.replace(/\s*!important\s*$/i, ''), d.prop)
        if (v) decls.push(`${d.prop}: ${v} !important`)
      })
      if (!decls.length) return
      const scoped = sels.map((x) => (/^\.shop(\s|$)/.test(x) ? `${SHOP} ${x.replace(/^\.shop\s*/, '')}` : `${SHOP} ${x}`).trim()).join(', ')
      let text = `${scoped} { ${decls.join('; ')}; }`
      const at = rule.parent?.type === 'atrule' ? rule.parent : null
      if (at) text = `@${at.name} ${at.params} { ${text} }`
      if (!seen.has(text)) { seen.add(text); rules.push(text) }
    })
  }
  return `/* Made by scripts/make-work-theme.mjs: do not edit by hand. */\n${rules.join('\n')}\n`
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync('src/shop-dark-auto.css', buildShopDark())
  writeFileSync('src/work-theme.css', buildWork())
  console.log('src/work-theme.css written')
}
