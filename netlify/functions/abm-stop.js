// The unsubscribe link in our emails to offices. One tap (or the mail app's own
// "Unsubscribe" button) and that business is never emailed again.
const page = (title, text) => new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;background:#f4f1fa;font-family:Arial,Helvetica,sans-serif;color:#1b1430"><div style="max-width:480px;margin:60px auto;padding:0 16px">
<div style="font-weight:800;font-size:20px;margin-bottom:14px"><span style="color:#7c3aed">Za</span>Market</div>
<div style="background:#fff;border-radius:16px;padding:24px;border:1px solid #e6def7"><h1 style="font-size:20px;margin:0 0 10px">${title}</h1><p style="line-height:1.55;margin:0">${text}</p></div></div></body></html>`,
{ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })

export default async function abmStop(req) {
  const token = new URL(req.url).searchParams.get('t') || ''
  if (!/^[0-9a-f-]{36}$/i.test(token)) return page('Link not recognised', 'This unsubscribe link is not complete. Reply STOP to our email and we will remove you by hand.')
  const base = process.env.VITE_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  try {
    const r = await fetch(`${base}/rest/v1/rpc/abm_stop`, { method: 'POST', headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify({ p_token: token }) })
    if (!r.ok) throw new Error(String(r.status))
  } catch {
    return page('Something went wrong', 'We could not record this just now. Reply STOP to our email and we will remove you by hand.')
  }
  return page('You are unsubscribed', 'We will not email your organisation again. Sorry for the interruption, and thank you.')
}

export const config = { path: '/api/abm-stop' }
