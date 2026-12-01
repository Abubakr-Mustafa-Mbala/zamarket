import { Link } from 'react-router-dom'
import { useAuth } from '../../lib/auth'
import { ROLE, DUTIES, DAILY, WEEKLY, APPROVALS, NOT_YOURS, RULES, TARGETS } from '../../lib/managerRole'

// "Your role": the Marketing manager's handbook inside the workspace.
export default function MyRole() {
  const { profile } = useAuth()
  const first = String(profile?.full_name || '').split(' ')[0]
  return (
    <div className="stack role-guide">
      <section className="role-hero">
        <img src="/icon-192.png" alt="" width="56" height="56" />
        <div>
          <h2>{first ? `Hi ${first}, welcome to ZaMarket` : 'Welcome to ZaMarket'}</h2>
          <p><b>{ROLE.title}.</b> {ROLE.purpose}</p>
          <p className="small"><b>The number you grow:</b> {ROLE.number}</p>
        </div>
      </section>

      <section className="card stack">
        <h3>Every morning (30 to 60 minutes)</h3>
        <ol className="role-steps">
          {DAILY.map((d) => <li key={d.what}><span>{d.what}</span><Link className="btn small" to={d.to}>{d.tool}</Link></li>)}
        </ol>
      </section>

      <section className="card stack">
        <h3>What you are responsible for</h3>
        <div className="role-duties">
          {DUTIES.map((d) => (
            <Link key={d.title} to={d.to} className="role-duty">
              <b>{d.title}</b>
              <span className="small">{d.body}</span>
              <span className="tiny role-tool">Open {d.tool} →</span>
            </Link>
          ))}
        </div>
      </section>

      <section className="card stack">
        <h3>Each week</h3>
        <ul className="role-week">{WEEKLY.map((w) => <li key={w.day}><b>{w.day}</b><span>{w.what} <Link to={w.to}>Open</Link></span></li>)}</ul>
      </section>

      <div className="inq-forms">
        <section className="card stack">
          <h3>The founder approves</h3>
          <ul className="small">{APPROVALS.map((a) => <li key={a}>{a}</li>)}</ul>
          <p className="tiny muted">Prepare these fully, then ask. The screens show you where each one waits.</p>
        </section>
        <section className="card stack">
          <h3>Kept with the founder</h3>
          <ul className="small">{NOT_YOURS.map((a) => <li key={a}>{a}</li>)}</ul>
          <p className="tiny muted">You see orders and sales, never money going out.</p>
        </section>
      </div>

      <section className="card stack">
        <h3>How we work</h3>
        <ul className="small">{RULES.map((r) => <li key={r}>{r}</li>)}</ul>
      </section>

      <section className="card stack">
        <h3>Starting targets</h3>
        <ul className="small">{TARGETS.map((t) => <li key={t}>{t}</li>)}</ul>
        <p className="tiny muted">Suggested for the first month. Agree the final numbers with the founder.</p>
      </section>
    </div>
  )
}
