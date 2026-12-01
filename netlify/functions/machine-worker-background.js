// Background function (the "-background" name makes Netlify answer 202 at once
// and let it run up to 15 minutes). Only signed tasks from our own server are run.
import { verify, runTask } from '../worker.js'

export default async function machineWorker(request) {
  let body = null
  try { body = await request.json() } catch { return new Response('bad request', { status: 400 }) }
  if (!verify(body?.task, body?.sig)) return new Response('not allowed', { status: 401 })
  try {
    const result = await runTask(body.task)
    console.log('machine worker', body.task.kind, JSON.stringify(result).slice(0, 500))
  } catch (e) {
    // never throw: Netlify would retry, and a retry must not pay twice (each task also checks it is still open)
    console.error('machine worker failed', body.task.kind, String(e?.message || e).slice(0, 300))
  }
  return new Response('done')
}
