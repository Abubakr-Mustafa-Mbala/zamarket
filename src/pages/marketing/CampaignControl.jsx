import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase, q } from '../../lib/supabase'
import { useAuth } from '../../lib/auth'
import { useData } from '../../lib/useData'
import { useToast } from '../../components/ui'
import { money } from '../../lib/format'

const objectives = {
  buyer: 'Find product or vehicle buyers',
  service: 'Acquire service customers',
  seller: 'Recruit sellers',
  affiliate: 'Recruit affiliates',
  partner: 'Acquire business partners',
  reactivate: 'Reengage previous customers',
  referral: 'Generate referrals',
  category: 'Promote a category',
}
const stateName = {
  draft: 'Draft', active: 'Active', paused: 'Paused', completed: 'Completed', archived: 'Archived',
  ready: 'Ready', awaiting_approval: 'Needs approval', approved: 'Approved', done: 'Done', skipped: 'Skipped',
}
const blank = { objective: 'service', offer: '', audience: '', region: 'Lusaka', qualification: '', target: 1, due_on: '', owner_id: '' }

export default function CampaignControl() {
  const [campaign, setCampaign] = useState('')
  const index = useData(() => q(supabase.rpc('growth_workspace')), [])
  return <div className="stack">
    <div className="card stack">
      <label>Campaign<select className="input" value={campaign} onChange={(e) => setCampaign(e.target.value)}>
        <option value="">Choose a campaign</option>
        {(index.data?.campaigns || []).map((item) => <option key={item.id} value={item.id}>
          {item.name}{item.state ? ' · ' + stateName[item.state] : ''}
        </option>)}
      </select></label>
      <Link to="/admin/marketing/campaigns">Create or manage tracking campaigns</Link>
      {index.error && <p role="alert">{index.error}</p>}
      {index.loading && <p>Loading campaigns…</p>}
    </div>
    {campaign && <CampaignPlan key={campaign} campaign={campaign} team={index.data?.team || []} refresh={index.reload} />}
  </div>
}

function CampaignPlan({ campaign, team, refresh }) {
  const { role } = useAuth()
  const canApprove = role === 'founder' || role === 'ops'
  const toast = useToast()
  const detail = useData(() => q(supabase.rpc('growth_workspace', { p_campaign: campaign })), [campaign])
  const [busy, setBusy] = useState(false)
  const [budget, setBudget] = useState('')
  const plan = detail.data?.plan

  async function change(name, args) {
    setBusy(true)
    try {
      const { error } = await supabase.rpc(name, args)
      if (error) { toast(error.message, true); return false }
      setBudget('')
      await Promise.all([detail.reload(), refresh()])
      return true
    } catch (error) {
      toast(error.message, true)
      return false
    } finally {
      setBusy(false)
    }
  }
  if (detail.loading) return <p>Loading plan…</p>
  if (detail.error) return <p role="alert">{detail.error}</p>
  const changeState = (p_state) => change('set_growth_plan', {
    p_campaign: campaign, p_state, p_budget: p_state === 'active' && budget !== '' ? Number(budget) : null,
  })
  return <div className="stack">
    {(!plan || plan.state === 'draft') && <PlanEditor plan={plan} team={team} busy={busy} save={(fields) => change('save_growth_plan', {
      payload: { ...fields, owner_id: canApprove ? fields.owner_id || null : null, campaign_id: campaign },
    })} />}
    {plan && <>
      <section className="card stack">
        <h2>{plan.offer}</h2>
        <p>{objectives[plan.objective]} · {stateName[plan.state]} · Target {plan.target} by {plan.due_on}</p>
        <p>{plan.audience} · {plan.region}</p>
        <p>{plan.qualification}</p>
        {plan.approved_budget_zmw != null && <p>Approved plan budget {money(plan.approved_budget_zmw)}. Set spending limits in the ad platform before running a campaign.</p>}
        <div className="fm-actions">
          {canApprove && ['draft', 'paused'].includes(plan.state) && <>
            <label>Authorize plan budget in K<input className="input" type="number" min="0" max="999999999999" step="0.01" value={budget} onChange={(e) => setBudget(e.target.value)} /></label>
            <button className="btn small primary" disabled={busy} onClick={() => changeState('active')}>{plan.state === 'paused' ? 'Resume' : 'Activate plan'}</button>
          </>}
          {plan.state === 'active' && <button className="btn small" disabled={busy} onClick={() => changeState('paused')}>Pause plan work</button>}
          {canApprove && ['active', 'paused'].includes(plan.state) && <button className="btn small" disabled={busy} onClick={() => changeState('completed')}>Complete plan</button>}
          {canApprove && plan.state === 'completed' && <button className="btn small" disabled={busy} onClick={() => changeState('archived')}>Archive plan</button>}
        </div>
        <p className="muted small">Plan controls apply to work in this queue. Check separate schedules and external platforms if you need to pause live activity.</p>
      </section>
      {canApprove && <CampaignSpend campaign={campaign} active={plan.state === 'active'} />}
      <section className="card stack">
        <h2>Channel work</h2>
        {detail.data.tasks.map((task) => <CampaignTask key={task.id} task={task} active={plan.state === 'active'} canApprove={canApprove} busy={busy}
          update={(p_state, p_evidence) => change('set_growth_task', { p_task: task.id, p_state, p_evidence })} />)}
      </section>
      <section className="card stack">
        <h2>Campaign results</h2>
        <p>{detail.data.attributed_orders} attributed paid orders · {detail.data.paid_offices} paying office accounts</p>
        <p>{Object.entries(detail.data.crm).length ? Object.entries(detail.data.crm).map(([stage, count]) => count + ' ' + stage).join(' · ') : 'No CRM leads linked to this campaign yet.'}</p>
        {plan.objective === 'seller' && <p>{detail.data.sellers_activated} recruited sellers with a paid order</p>}
        {plan.objective === 'affiliate' && <p>{detail.data.affiliates_selling} recruited affiliates with a paid order</p>}
        {detail.data.crm_queue.length > 0 && <>
          <h3>Leads to work</h3>
          <ul>{detail.data.crm_queue.map((lead) => <li key={lead.id}>
            <Link to={'/admin/marketing/leads?open=' + lead.id}>{lead.name || 'Lead'}</Link>
            <span> · {lead.stage} · {lead.owner || 'Unassigned'}{lead.due ? ' · due ' + lead.due : ''}</span>
          </li>)}</ul>
        </>}
        <details><summary>Recent decisions and actions</summary>
          <ul>{detail.data.events.map((event) => <li key={event.id}>{new Date(event.created_at).toLocaleString()} · {event.action.replaceAll('_', ' ')}{event.evidence ? ' · ' + event.evidence : ''}</li>)}</ul>
        </details>
      </section>
    </>}
  </div>
}

function PlanEditor({ plan, team, busy, save }) {
  const [fields, setFields] = useState(() => ({ ...blank, ...plan }))
  const field = (key) => ({
    value: fields[key] ?? '',
    onChange: (e) => setFields((previous) => ({ ...previous, [key]: e.target.value })),
  })
  return <form className="card stack" onSubmit={(e) => { e.preventDefault(); void save(fields) }}>
    <h2>{plan ? 'Edit draft' : 'Set the objective'}</h2>
    <label>Objective<select className="input" {...field('objective')}>
      {Object.entries(objectives).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
    </select></label>
    <label>Offer<input className="input" required minLength={3} maxLength={200} {...field('offer')} /></label>
    <label>Who should act<input className="input" required minLength={3} maxLength={200} {...field('audience')} /></label>
    <label>Location<input className="input" required minLength={2} maxLength={100} {...field('region')} /></label>
    <label>What qualifies an opportunity<textarea className="input" required minLength={3} maxLength={600} {...field('qualification')} /></label>
    <label>Target count<input className="input" type="number" required min="1" max="100000" {...field('target')} /></label>
    <label>Due date<input className="input" type="date" required {...field('due_on')} /></label>
    {team.length > 0 && <label>Owner<select className="input" {...field('owner_id')}>
      <option value="">Keep current owner or assign to me</option>
      {team.map((item) => <option key={item.id} value={item.id}>{item.name || 'Team member'}</option>)}
    </select></label>}
    <button className="btn primary" type="submit" disabled={busy}>Save and prepare channel work</button>
  </form>
}

function CampaignSpend({ campaign, active }) {
  const toast = useToast()
  const { data, loading, error, reload } = useData(() => q(supabase.rpc('growth_spend_report', { p_campaign: campaign })), [campaign])
  const [category, setCategory] = useState('ads')
  const [item, setItem] = useState('')
  const [amount, setAmount] = useState('')
  const [reference, setReference] = useState(() => crypto.randomUUID())
  const [busy, setBusy] = useState(false)
  const [closing, setClosing] = useState(null)
  const [actual, setActual] = useState('')
  const [note, setNote] = useState('')
  const labels = { research: 'Research', ads: 'Advertising', referrals: 'Referrals', contractors: 'Contractors', other: 'Other' }

  async function record(name, payload) {
    setBusy(true)
    try {
      const response = await supabase.rpc(name, payload)
      if (response.error) { toast(response.error.message, true); return false }
      await reload()
      return true
    } catch (err) {
      toast(err.message, true)
      return false
    } finally {
      setBusy(false)
    }
  }
  async function reserve(e) {
    e.preventDefault()
    if (await record('reserve_growth_spend', {
      p_campaign: campaign, p_id: reference, p_category: category, p_item: item, p_amount: Number(amount),
    })) { setAmount(''); setItem(''); setReference(crypto.randomUUID()) }
  }
  async function finish(e) {
    e.preventDefault()
    if (await record('finish_growth_spend', { p_id: closing.id, p_actual: actual === '' ? null : Number(actual), p_note: note })) setClosing(null)
  }
  if (loading && !data) return <p>Loading spending records…</p>
  if (error) return <p role="alert">{error}</p>
  if (!data) return null
  const remaining = Number(data.budget) - Number(data.actual) - Number(data.reserved)
  return <section className="card stack">
    <h2>Campaign spending</h2>
    <p>{money(data.reserved)} reserved · {money(data.actual)} reconciled · {money(Math.abs(remaining))} {remaining < 0 ? 'over budget' : 'available'}</p>
    {active && <form className="stack" onSubmit={reserve}>
      <label>Category<select className="input" value={category} onChange={(e) => setCategory(e.target.value)}>
        {Object.entries(labels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>Planned spending<input className="input" required minLength={3} maxLength={180} value={item} onChange={(e) => setItem(e.target.value)} /></label>
      <label>Reserve in K<input className="input" type="number" required min="0.01" step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
      <button type="submit" className="btn small" disabled={busy}>Reserve</button>
    </form>}
    {data.items.length > 0 && <ul className="stack">{data.items.map((entry) => <li key={entry.id}>
      <b>{entry.item}</b> · {labels[entry.category]} · {entry.state}{entry.state !== 'cancelled' && ' · ' + money(entry.actual_zmw ?? entry.reserved_zmw)}
      {entry.state === 'reserved' && <button type="button" className="btn small" onClick={() => { setClosing(entry); setActual(''); setNote('') }}>Reconcile or cancel</button>}
    </li>)}</ul>}
    {closing && <form className="stack" onSubmit={finish}>
      <b>{closing.item}</b>
      <label>Actual amount in K. Leave blank to cancel.<input className="input" type="number" min="0" step="0.01" value={actual} onChange={(e) => setActual(e.target.value)} /></label>
      <label>Receipt reference or reason for cancellation<input className="input" required maxLength={600} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      <div className="fm-actions"><button type="submit" className="btn small" disabled={busy || !note.trim()}>{actual === '' ? 'Cancel reservation' : 'Reconcile actual spend'}</button>
        <button type="button" className="btn small" onClick={() => setClosing(null)}>Back</button></div>
    </form>}
  </section>
}

function CampaignTask({ task, active, canApprove, busy, update }) {
  const [evidence, setEvidence] = useState('')
  const submit = async (state) => { if (await update(state, evidence)) setEvidence('') }
  const actionable = active && ['ready', 'awaiting_approval', 'approved'].includes(task.state)
  return <article className="stack">
    <div><b>{task.title}</b> · {stateName[task.state]}</div>
    <p>{task.rationale}</p>
    <Link to={task.route}>Open workspace</Link>
    {actionable && <>
      <label>Evidence or decision note<input className="input" maxLength={600} value={evidence} onChange={(e) => setEvidence(e.target.value)} /></label>
      <div className="fm-actions">
        {canApprove && task.state === 'awaiting_approval' && <button className="btn small primary" disabled={busy || !evidence.trim()} onClick={() => submit('approved')}>Approve action</button>}
        {['ready', 'approved'].includes(task.state) && <button className="btn small primary" disabled={busy || !evidence.trim()} onClick={() => submit('done')}>Record as done</button>}
        <button className="btn small" disabled={busy || !evidence.trim()} onClick={() => submit('skipped')}>Skip</button>
      </div>
    </>}
  </article>
}
