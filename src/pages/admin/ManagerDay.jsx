import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { waNumber } from '../../lib/phone'
import { useToast } from '../../components/ui'
import { DAY_STEPS, dayReport, shortSince } from '../../lib/managerDay'

// "Your day": the Marketing Manager's whole job as one checklist, top to
// bottom. Each step says what to do, opens the right place, has a short
// "How?" and is ticked when done. Ticks start fresh every morning (Lusaka
// time). Under it: the Facebook groups list and affiliates to check on.
// Counts that the system already knows (orders, questions, calls, new
// partners) come from the Today board, passed in as `live`.
// The small card on the Today board: progress and the next step. Tapping it
// opens My day.
export function DayCard() {
  const { data: d } = useData(async () => {
    const { data } = await supabase.rpc('manager_day')
    return data || null
  }, [])
  const done = new Set(d?.done || [])
  const ticked = DAY_STEPS.filter((s) => done.has(s.id)).length
  const next = DAY_STEPS.find((s) => !done.has(s.id))
  const pct = Math.round((ticked / DAY_STEPS.length) * 100)
  const off = d?.day_off && d?.weekday && d.day_off.toLowerCase() === d.weekday.toLowerCase()
  return (
    <Link to="/admin/marketing/day" className="of-card md-card" aria-label={`My day: ${ticked} of ${DAY_STEPS.length} steps done. Open my day`}>
      <svg className="md-ring" viewBox="0 0 54 54" width="54" height="54" aria-hidden>
        <circle cx="27" cy="27" r="22" className="md-ring-bg" />
        <circle cx="27" cy="27" r="22" className="md-ring-fg" strokeDasharray={`${(138.2 * pct) / 100} 138.2`} transform="rotate(-90 27 27)" />
        <text x="27" y="31.5" textAnchor="middle">{d ? `${ticked}/${DAY_STEPS.length}` : '…'}</text>
      </svg>
      <div className="md-ht">
        <h2>My day</h2>
        <p>{!d ? 'Loading…' : off ? 'Today is your day off. Rest.' : next ? <>Next: <b>{next.title}</b></> : 'All done today. JazakAllahu khairan!'}</p>
      </div>
      <span className="btn sm primary">{ticked ? 'Continue' : 'Start my day'}</span>
    </Link>
  )
}

export default function ManagerDay({ live, founderPhone, firstName }) {
  const toast = useToast()
  const [how, setHow] = useState('')
  const [adding, setAdding] = useState(false)
  const [g, setG] = useState({ name: '', link: '', members: '', selling: 'yes' })
  const [nums, setNums] = useState(null)
  const [mine, setMine] = useState(null)
  const [removed, setRemoved] = useState(null)
  const { data: d, error, reload } = useData(async () => {
    const { data, error: e } = await supabase.rpc('manager_day')
    if (e) throw new Error(/manager_day|schema cache/i.test(e.message) ? 'Your checklist is being switched on. Try again in a few minutes.' : e.message)
    return data
  }, [])

  if (error) return <section className="of-card md"><div className="of-body"><p className="small muted">{error}</p><button type="button" className="btn sm" onClick={reload}>Try again</button></div></section>
  if (!d) return <section className="of-card md md-wait" aria-busy="true"><div className="of-body"><p className="small muted">Loading your day…</p></div></section>

  const done = new Set(mine && mine.day === d.today ? mine.done : (d.done || []))
  const quiet = d.quiet || []
  const groups = d.groups || []
  const links = d.links || {}
  const counts = {
    ...live,
    groupsJoined: Number(d.groups_joined_today) || 0,
    groupsShared: Number(d.groups_shared_today) || 0,
    quiet: quiet.length,
  }
  const steps = DAY_STEPS
  const total = steps.length
  const ticked = steps.filter((s) => done.has(s.id)).length
  const pct = Math.round((ticked / total) * 100)
  const isDayOff = d.day_off && d.weekday && d.day_off.toLowerCase() === d.weekday.toLowerCase()
  const calls = nums?.calls ?? d.calls
  const posts = nums?.posts ?? d.posts
  const note = nums?.note ?? (d.note || '')

  const tick = async (id, on) => {
    const next = new Set(done); if (on) next.add(id); else next.delete(id)
    setMine({ day: d.today, done: [...next] })
    const { error: e } = await supabase.rpc('manager_day_tick', { p_task: id, p_done: on })
    if (e) { toast(e.message, true); setMine(null); reload() }
  }
  const saveNums = async (extra = {}) => {
    const { error: e } = await supabase.rpc('manager_day_save', { p_calls: Number(calls) || 0, p_posts: Number(posts) || 0, p_note: note, p_reported: !!extra.reported })
    if (e) { toast(e.message, true); return false }
    return true
  }
  const report = async () => {
    if (!(await saveNums({ reported: true }))) return
    const text = dayReport({ firstName, steps, done, counts, calls, posts, note, groups: groups.length })
    window.open(`https://wa.me/${waNumber(founderPhone)}?text=${encodeURIComponent(text)}`, '_blank', 'noopener')
    if (!done.has('report')) tick('report', true)
  }
  const addGroup = async (e) => {
    e.preventDefault()
    if (g.name.trim().length < 2) return toast('Write the group name first.', true)
    const { error: er } = await supabase.rpc('manager_group_add', { p_name: g.name, p_link: g.link, p_members: g.members ? Number(String(g.members).replace(/\D/g, '')) : null, p_selling: g.selling })
    if (er) return toast(er.message, true)
    setG({ name: '', link: '', members: '', selling: 'yes' }); setAdding(false); toast('Group added.'); reload()
  }
  const groupDo = async (id, action) => {
    const { error: er } = await supabase.rpc('manager_group_update', { p_id: id, p_action: action })
    if (er) return toast(er.message, true)
    setRemoved(action === 'remove' ? groups.find((x) => x.id === id) : null)
    reload()
  }
  const checkIn = (a) => {
    tick(`aff:${a.id}`, true)
    setTimeout(reload, 1200)
  }
  const openFor = (s) => {
    const to = typeof s.to === 'function' ? s.to(links) : s.to
    if (!to) return null
    const label = s.open || 'Open'
    if (to.startsWith('#')) return <a className="btn sm" href={to}>{label}</a>
    if (to.startsWith('/')) return <Link className="btn sm" to={to}>{label}</Link>
    return <a className="btn sm" href={to} target="_blank" rel="noreferrer">{label}</a>
  }

  let lastPart = ''
  return (
    <>
      <section className="of-card md" aria-labelledby="md-h">
        <header className="md-head">
          <svg className="md-ring" viewBox="0 0 54 54" width="54" height="54" aria-hidden>
            <circle cx="27" cy="27" r="22" className="md-ring-bg" />
            <circle cx="27" cy="27" r="22" className="md-ring-fg" strokeDasharray={`${(138.2 * pct) / 100} 138.2`} transform="rotate(-90 27 27)" />
            <text x="27" y="31.5" textAnchor="middle">{ticked}/{total}</text>
          </svg>
          <div className="md-ht">
            <h2 id="md-h">Your day, {new Date(`${d.today}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })}</h2>
            <p>{isDayOff ? 'Today is your day off. Rest; nothing here is expected of you.' : ticked === total ? 'All done. JazakAllahu khairan!' : 'Go from top to bottom. Tick each step when it is done.'}</p>
          </div>
          <button type="button" className="btn sm primary" onClick={report}>{d.reported_at ? 'Send the report again' : 'Send day report to Abubakr'}</button>
        </header>
        <div className="of-body md-list">
          {steps.map((s) => {
            const head = s.part !== lastPart ? (lastPart = s.part) : null
            const on = done.has(s.id)
            const info = s.info ? s.info(counts) : ''
            return (
              <div key={s.id}>
                {head && <p className="md-part">{head}</p>}
                <div className={`md-step${on ? ' on' : ''}`}>
                  <label className="md-box">
                    <input type="checkbox" checked={on} onChange={(e) => tick(s.id, e.target.checked)} />
                    <span aria-hidden><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3"><path d="m5 12 5 5L20 7" /></svg></span>
                    <span className="md-sr">{s.title}</span>
                  </label>
                  <div className="md-t">
                    <b>{s.title}</b>
                    <small>{info || s.sub}</small>
                    {how === s.id && <ul className="md-how">{s.how.map((h) => <li key={h}>{h}</li>)}</ul>}
                  </div>
                  <div className="md-acts">
                    <button type="button" className="md-q" aria-expanded={how === s.id} onClick={() => setHow(how === s.id ? '' : s.id)}>How?</button>
                    {s.id === 'report'
                      ? <button type="button" className="btn sm" onClick={report}>Send</button>
                      : openFor(s)}
                  </div>
                </div>
                {s.id === 'numbers' && how !== s.id && (
                  <div className="md-nums">
                    <label>People called or messaged<input inputMode="numeric" value={calls} onChange={(e) => setNums({ calls: e.target.value.replace(/\D/g, ''), posts, note })} onBlur={() => saveNums()} /></label>
                    <label>Posts made today<input inputMode="numeric" value={posts} onChange={(e) => setNums({ calls, posts: e.target.value.replace(/\D/g, ''), note })} onBlur={() => saveNums()} /></label>
                    <label className="md-note">Anything Abubakr should know<input value={note} maxLength={600} placeholder="A complaint, a big buyer, an idea…" onChange={(e) => setNums({ calls, posts, note: e.target.value })} onBlur={() => saveNums()} /></label>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      <div className="of-g11">
        <section className="of-card" id="md-quiet">
          <header><h3>Check on affiliates</h3><Link to="/admin/marketing/partners">All affiliates</Link></header>
          <div className="of-body">
            {quiet.length ? quiet.map((a) => (
              <div className="of-task" key={a.id}>
                <span className="of-ti">{String(a.name || '?').trim().charAt(0).toUpperCase()}</span>
                <div><b>{String(a.name || '').trim()}</b><small>{a.last_sale ? `Last sale ${shortSince(a.last_sale)}` : 'No sale yet'}, {Number(a.clicks) ? `${a.clicks} visit${Number(a.clicks) === 1 ? '' : 's'} from their link this week` : 'no visits from their link this week'}</small></div>
                <a className="btn sm" onClick={() => checkIn(a)} href={`https://wa.me/${waNumber(a.phone)}?text=${encodeURIComponent(`Assalamu alaikum ${String(a.name || '').trim().split(' ')[0]}, this is ${firstName || 'the team'} from ZaMarket. How is the sharing going? Can I help you pick a few products or cars to share this week?`)}`} target="_blank" rel="noreferrer">WhatsApp</a>
              </div>
            )) : <p className="small muted">Every affiliate has made a sale in the last 2 weeks or was checked on this week.</p>}
            <p className="small muted mt-note">These affiliates have had no sale in 2 weeks. Message each one kindly; once you tap WhatsApp they leave this list for a week.</p>
          </div>
        </section>

        <section className="of-card" id="md-groups">
          <header><h3>Your Facebook groups</h3><span>{groups.length} joined, {counts.groupsShared} shared in today</span></header>
          <div className="of-body">
            {adding ? (
              <form className="md-gform" onSubmit={addGroup}>
                <label>Group name<input value={g.name} onChange={(e) => setG({ ...g, name: e.target.value })} placeholder="Lusaka Buy and Sell" /></label>
                <label>Link (optional)<input value={g.link} onChange={(e) => setG({ ...g, link: e.target.value })} placeholder="https://www.facebook.com/groups/…" /></label>
                <label>Members<input inputMode="numeric" value={g.members} onChange={(e) => setG({ ...g, members: e.target.value })} placeholder="25000" /></label>
                <label>Selling allowed?<select value={g.selling} onChange={(e) => setG({ ...g, selling: e.target.value })}><option value="yes">Yes</option><option value="some_days">Some days only</option><option value="no">No (just helpful posts)</option></select></label>
                <div className="md-gacts"><button type="submit" className="btn sm primary">Add group</button><button type="button" className="btn sm" onClick={() => setAdding(false)}>Cancel</button></div>
              </form>
            ) : <button type="button" className="btn sm" onClick={() => setAdding(true)}>+ Add a group you joined</button>}
            {removed && <p className="md-undo small">Removed {removed.name}. <button type="button" className="md-q" onClick={() => groupDo(removed.id, 'restore')}>Undo</button></p>}
            {groups.length > 0 && (
              <table className="of-table md-gt"><tbody>{groups.map((x) => {
                const today = x.last_shared === d.today
                return (
                  <tr key={x.id}>
                    <td>{x.link ? <a href={x.link} target="_blank" rel="noreferrer"><b>{x.name}</b></a> : <b>{x.name}</b>}<br /><span className="muted">{x.members ? `${Number(x.members).toLocaleString()} members, ` : ''}{{ yes: 'selling allowed', some_days: 'selling some days', no: 'no selling' }[x.selling]}{x.last_shared ? `, last shared ${today ? 'today' : shortSince(x.last_shared)}` : ', not shared yet'}</span></td>
                    <td className="num">
                      <button type="button" className={`btn sm${today ? ' md-on' : ''}`} onClick={() => groupDo(x.id, today ? 'unshared' : 'shared')}>{today ? 'Shared today' : 'I shared here'}</button>
                      <button type="button" className="md-x" aria-label={`Remove ${x.name}`} onClick={() => groupDo(x.id, 'remove')}>×</button>
                    </td>
                  </tr>
                )
              })}</tbody></table>
            )}
            <p className="small muted mt-note">Join a few groups a day, not dozens. Change the words and photo for each group, and never paste the same link everywhere: that is what gets accounts blocked.</p>
          </div>
        </section>
      </div>
    </>
  )
}
