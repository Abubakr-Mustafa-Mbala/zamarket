import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

// Input, Select and Textarea from ui.jsx hand onChange the value itself, not
// the event: `(e) => set(e.target.value)` on them throws on every key, so the
// box looks frozen (this froze "Mark as paid": the reference would not type).
test('no ui Input, Select or Textarea reads e.target from its onChange', () => {
  const files = []
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.jsx')) files.push(p) } }
  walk('src')
  const bad = []
  for (const f of files) {
    const s = fs.readFileSync(f, 'utf8')
    for (const m of s.matchAll(/<(Input|Select|Textarea)\b(?:[^<>]|=>)*?onChange=\{\(?(\w+)\)?\s*=>[^}]*?\b\2\.target/gs)) bad.push(`${f}:${s.slice(0, m.index).split('\n').length}`)
  }
  assert.deepEqual(bad, [])
})
