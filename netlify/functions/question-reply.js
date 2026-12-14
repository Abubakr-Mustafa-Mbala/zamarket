// Emails the team's answer to the person who asked. Only a signed-in team
// member can send it: the question is read with their own sign-in, so the
// database decides (row-level security), not this function.
import { answerMessage } from '../../src/lib/questionText.js'

const fail = (status, message) => new Response(JSON.stringify({ message }), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
})

export default async function questionReply(request) {
  if (request.method !== 'POST') return fail(405, 'Method not allowed')
  const sb = process.env.VITE_SUPABASE_URL
  const anon = process.env.VITE_SUPABASE_ANON_KEY
  const resend = process.env.RESEND_API_KEY
  if (!sb || !anon) return fail(503, 'Not configured')
  if (!resend) return fail(503, 'Email is not set up (RESEND_API_KEY is missing)')

  const token = (request.headers.get('authorization') || '').match(/^Bearer\s+(.+)$/i)?.[1]
  if (!token) return fail(401, 'Sign in to send answers')
  let id = ''
  try { id = String((await request.json())?.id || '') } catch { return fail(400, 'Bad request') }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return fail(400, 'Bad request')

  const as = { apikey: anon, Authorization: `Bearer ${token}` }
  try {
    const res = await fetch(`${sb}/rest/v1/questions?id=eq.${id}&select=ref,asked,answer,name,email,slug,status,video_url`, { headers: as, signal: AbortSignal.timeout(6000) })
    if (res.status === 401) return fail(401, 'Sign-in expired')
    const q = res.ok ? (await res.json())[0] : null
    if (!q) return fail(403, 'Question not found or not allowed')
    if (!q.email) return fail(409, 'This person did not leave an email address')
    if (!String(q.answer || '').trim()) return fail(409, 'Write the answer first')

    const sent = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${resend}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: process.env.QUESTIONS_FROM || 'ZaMarket <hello@zamarket.shop>',
        to: [q.email],
        reply_to: process.env.REPLY_TO || 'hello@zamarket.shop',
        subject: `Your question to ZaMarket (${q.ref})`,
        text: answerMessage(q, { channel: 'email' }),
      }),
      signal: AbortSignal.timeout(8000),
    })
    if (!sent.ok) return fail(502, `The email service refused it: ${(await sent.text()).slice(0, 200)}`)

    await fetch(`${sb}/rest/v1/rpc/mark_question_sent`, {
      method: 'POST', headers: { ...as, 'content-type': 'application/json' },
      body: JSON.stringify({ p_id: id, p_via: 'email' }), signal: AbortSignal.timeout(5000),
    }).catch(() => null)
    return new Response(JSON.stringify({ sent: true }), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
  } catch { return fail(503, 'Could not send right now. Try again in a minute.') }
}

