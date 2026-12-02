import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runTask } from '../netlify/worker.js'

const migration = readFileSync('supabase/migrations/20261202c_acquisition_controls_REVIEW.sql', 'utf8')

test('the release bundle contains the exact acquisition migration', () => {
  const bundle = readFileSync('supabase/run-in-supabase.sql', 'utf8')
  const start = bundle.indexOf('\n\n', bundle.indexOf('-- SECTION 57 of 58')) + 2
  assert.equal(bundle.slice(start, start + migration.length), migration)
  assert.equal(migration.match(/^commit;/gm)?.length, 1)
  assert.match(migration, /^commit;\s*$(?![\s\S])/m)
  const declarations = [...migration.matchAll(/^create or replace function ([^(]+)/gm)].map((match) => match[1])
  assert.equal(new Set(declarations).size, declarations.length)
})

test('a duplicate delivery cannot enter the discovery provider path', async (t) => {
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(String(url))
    assert.deepEqual(JSON.parse(init.body), { p_run: 'already-started' })
    return Response.json(false)
  })
  const result = await runTask({ kind: 'discovery', claim: { run: 'already-started' } }, {
    VITE_SUPABASE_URL: 'https://db.example',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture',
  })
  assert.deepEqual(result, { skipped: 'run already closed' })
  assert.deepEqual(calls, ['https://db.example/rest/v1/rpc/start_discovery_worker'])
})

test('possible matches stay out of automatic buyer email, and payment needs explicit evidence', () => {
  assert.match(migration, /q\.notify[^\n]+not coalesce\(\(f->>'possible'\)::boolean, false\)/)
  assert.match(migration, /payment_status::text = 'paid', coalesce\(r\.subtotal/)
  assert.match(migration, /plan_id uuid primary key references public\.meal_plans/)
  assert.match(migration, /status = 'invalidated'/)
})


test('every function body in SQL 57 and 58 is quoted so PostgreSQL can read it', () => {
  for (const f of ['supabase/migrations/20261202c_acquisition_controls_REVIEW.sql', 'supabase/migrations/20261202d_growth_coordination_REVIEW.sql']) {
    const sql = readFileSync(f, 'utf8')
    // a lone "$" opening or closing a body (a "$$" lost on the way) breaks the whole file
    assert.doesNotMatch(sql, / as \$\n/, f)
    assert.doesNotMatch(sql, /^end \$;/m, f)
    // the size pattern ends in "$": its function needs its own tag, or "$$" closes the body early
    if (/\$\$size\$/.test(sql)) assert.match(sql, /abm_score[\s\S]*?as \$abm\$/, f)
  }
})
