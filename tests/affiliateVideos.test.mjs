import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('affiliates make videos with their own link; the AI voice is only by request; sellers do not get it', () => {
  const vm = read('src/pages/admin/VideoMaker.jsx')
  assert.match(vm, /VideoMaker\(\{ affiliate = false \}\)/)
  assert.match(vm, /code = asFor\?\.code \|\| profile\?\.partner\?\.code/)
  assert.match(vm, /reseller:resellers\(full_name,code\)/)
  assert.match(vm, /request_video/)
  assert.match(vm, /answer_video_request/)
  assert.match(vm, /Ask for the AI voice/)
  assert.match(read('src/App.jsx'), /<VideoMaker affiliate \/>/)
  assert.doesNotMatch(read('src/App.jsx'), /<VideoMaker seller/)
  assert.match(read('src/components/Shell.jsx'), /\/sell\/videos/)
  assert.doesNotMatch(read('src/components/Shell.jsx'), /\/vendor\/videos/)
  const sql = read('supabase/migrations/20261130a_affiliate_videos_REVIEW.sql')
  assert.match(sql, /p_task in \('lead', 'voice'\)[\s\S]*Marketing permission required/)
  assert.match(sql, /Only approved affiliates can make videos/)
  assert.match(sql, /Videos can only be made of live listings/)
  assert.match(sql, /reseller_id = my_reseller_id\(\)/)
  assert.match(read('supabase/run-in-supabase.sql'), /SECTION 43 of 49 — 20261130a_affiliate_videos_REVIEW\.sql/)
  const ai = read('netlify/functions/ai-assist.js')
  assert.match(ai, /'cook_praise', 'car_research', 'car_lines'\]/)
})

test('background sound can be removed or changed after a video is made', () => {
  const n = read('src/lib/videoNasheed.js')
  assert.match(n, /export (async )?function replaceSound/)
  assert.match(n, /plain: voice \? wavOf\(voice\) : null/)
  assert.match(read('src/lib/videoRender.js'), /plain/)
  assert.match(read('src/lib/videoJobs.js'), /plain/)
  const vm = read('src/pages/admin/VideoMaker.jsx')
  assert.match(vm, /Remove the background sound/)
  assert.match(vm, /Change the nasheed/)
})
