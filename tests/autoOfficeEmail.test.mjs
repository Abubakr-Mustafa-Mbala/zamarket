import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { emailHtml, emailText } from '../netlify/functions/alert-tick.js'

const sql = fs.readFileSync('supabase/migrations/20261203a_auto_office_email_REVIEW.sql', 'utf8')

test('automatic office emails: only when switched on, in office hours, capped, once plus one follow-up', () => {
  assert.match(sql, /where auto_email and status = 'active'/)
  assert.match(sql, /isodow from t\) > 5 or extract\(hour from t\) < 8 or extract\(hour from t\) >= 16/)
  assert.match(sql, /sent_today >= p\.email_per_day/)
  assert.match(sql, /not b\.opted_out/)
  assert.match(sql, /coalesce\(b\.follow_ups, 0\) = 0/)
  assert.match(sql, /if not can_approve\(\) then raise exception/)
  assert.match(sql, /grant execute on function public\.abm_auto_email\(\) to service_role/)
})

test('outreach emails say why they came and carry an unsubscribe link', () => {
  const m = { kind: 'abm_outreach', to_email: 'info@acme.co.zm', body: 'Hello Acme team,\n\nLunch.', link: '/go/office-lunch', unsubscribe: 'https://zamarket.shop/api/abm-stop?t=abc' }
  const html = emailHtml('Lunch', m.body, m.link, undefined, m)
  assert.match(html, /listed publicly as a contact/)
  assert.match(html, /api\/abm-stop\?t=abc/)
  assert.match(html, /See the menu and prices/)
  assert.doesNotMatch(html, /turn emails off from the bell/)
  assert.match(emailText(m), /Unsubscribe: https:\/\/zamarket\.shop\/api\/abm-stop\?t=abc/)
  // ordinary alerts unchanged
  assert.match(emailHtml('New order', 'x', '/admin'), /turn emails off from the bell/)
})
