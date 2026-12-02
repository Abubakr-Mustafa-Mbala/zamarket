import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useLocation } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { money } from '../lib/format'
import { chime, soundOn, setSound, unlock } from '../lib/chime'
import { pushSupported, needsHomeScreen, enablePush, disablePush, currentSubscription } from '../lib/push'
import { whenText, exactTime, TODO_HIDDEN } from '../lib/notifications'

// A notification the operating system shows, so an order that arrives while
// ZaMarket is in another tab still reaches you. The browser only allows this
// after you have granted permission, and only while the site is open
// somewhere — it is not a replacement for a phone alert when everything is
// closed, and it never pretends to be.
export const canNotify = () => typeof Notification !== 'undefined'
export const notifyState = () => (canNotify() ? Notification.permission : 'unsupported')

export async function askToNotify() {
  if (!canNotify()) return 'unsupported'
  try { return await Notification.requestPermission() } catch { return 'denied' }
}

// While ZaMarket is open in another tab and phone alerts are off, the browser
// shows the newest one; tapping it opens that exact item.
function notify(item, go) {
  if (!canNotify() || Notification.permission !== 'granted') return
  try {
    const n = new Notification(item.title, { body: item.body || '', tag: `zm-${item.id}` })
    n.onclick = () => { try { window.focus() } catch { /* ignore */ } go(item); n.close() }
  } catch { /* some browsers refuse outside a service worker; the chime still plays */ }
}

const agoShort = (iso) => {
  if (!iso) return null
  const mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000)
  if (mins < 60) return `${Math.max(1, mins)} min`
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return `${hrs} hr${hrs > 1 ? 's' : ''}`
  const days = Math.round(hrs / 24)
  return `${days} day${days > 1 ? 's' : ''}`
}

const ASKED = 'zamarket-alerts-asked'
const asked = () => { try { return !!localStorage.getItem(ASKED) } catch { return true } }
const markAsked = () => { try { localStorage.setItem(ASKED, '1') } catch { /* ignore */ } }

// The bell has two lists:
//   Notifications: one line per thing that happened, newest first, with when
//     it happened and a short description; tapping opens that exact item.
//     Read and deleted are kept on the server, so they stay that way on
//     every device (they used to live in this browser only, and came back).
//   To do: the open work, counted live (orders to confirm, payouts...). It
//     empties itself as the work is done.
// No switches on its front: alerts are offered once, and the choices live
// behind the gear.
// The number on the phone's ZaMarket icon comes from the alerts sitting in
// the phone's notification tray. Once you've looked, take them away too.
export async function clearPhoneAlerts() {
  try { if (navigator.clearAppBadge) await navigator.clearAppBadge() } catch { /* not supported */ }
  try {
    if (!('serviceWorker' in navigator)) return
    const reg = await navigator.serviceWorker.getRegistration()
    const list = reg ? await reg.getNotifications() : []
    list.forEach((n) => n.close())
  } catch { /* not supported */ }
}

export default function ActionBell() {
  const { user } = useAuth() || {}
  const navigate = useNavigate()
  const location = useLocation()
  const [items, setItems] = useState([])
  const [unread, setUnread] = useState(0)
  const [more, setMore] = useState(false)
  const [groups, setGroups] = useState([])
  const [open, setOpen] = useState(false)
  const [view, setView] = useState('inbox')
  const [sound, setSoundOn] = useState(soundOn())
  const [pushOn, setPushOn] = useState(false)
  const [pushBusy, setPushBusy] = useState(false)
  const [pushNote, setPushNote] = useState('')
  const pushRef = useRef(false)
  useEffect(() => { pushRef.current = pushOn }, [pushOn])
  const [emailOn, setEmailOn] = useState(true)
  const [offer, setOffer] = useState(false)
  useEffect(() => {
    currentSubscription().then((sub) => {
      setPushOn(!!sub)
      // Offer alerts once per device, a moment after the dashboard opens.
      if (!sub && !asked() && (pushSupported() || canNotify())) setTimeout(() => setOffer(true), 1500)
    })
  }, [])
  useEffect(() => {
    if (!user?.id) return
    supabase.from('alert_prefs').select('email').eq('user_id', user.id).maybeSingle()
      .then(({ data }) => { if (data) setEmailOn(data.email !== false) }, () => {})
  }, [user?.id])

  // One tap turns on everything this device can do: the sound inside the
  // dashboard, and phone alerts that arrive with ZaMarket closed.
  const turnOn = async () => {
    unlock(); setSound(true); setSoundOn(true); chime()
    setPushBusy(true); setPushNote('')
    let r = { ok: false, reason: '' }
    if (pushSupported() && !needsHomeScreen()) r = await enablePush()
    else if (canNotify()) { const p = await askToNotify(); r = { ok: p === 'granted', reason: p === 'granted' ? '' : 'Notifications are blocked for this site in your browser settings.' } }
    else r = { ok: false, reason: needsHomeScreen() ? 'On an iPhone, add ZaMarket to your home screen first, then turn alerts on from there.' : 'This browser cannot show alerts.' }
    setPushOn(!!r.ok && pushSupported()); setPushNote(r.ok ? '' : r.reason); setPushBusy(false)
    markAsked(); setOffer(false)
    return r.ok
  }
  const togglePush = async () => {
    if (pushOn) { setPushBusy(true); await disablePush(); setPushOn(false); setPushBusy(false); return }
    await turnOn()
  }
  const toggleEmail = async () => {
    const v = !emailOn
    setEmailOn(v)
    if (user?.id) await supabase.from('alert_prefs').upsert({ user_id: user.id, email: v, updated_at: new Date().toISOString() })
  }
  const box = useRef(null)
  const known = useRef(null)   // ids already seen in this tab, to chime only for new ones

  const go = (n) => {
    setOpen(false)
    if (!n.read) {
      setItems((list) => list.map((x) => (x.id === n.id ? { ...x, read: true } : x)))
      setUnread((u) => Math.max(0, u - 1))
      supabase.rpc('notif_read', { p_ids: [n.id] }).then(() => {}, () => {})
    }
    if (n.link) navigate(n.link)
  }
  const goRef = useRef(go)
  goRef.current = go

  const load = async () => {
    const [inbox, todo] = await Promise.all([
      supabase.rpc('notif_list', { p_limit: 40 }),
      supabase.rpc('action_center'),
    ])
    if (!todo.error) setGroups((Array.isArray(todo.data) ? todo.data : []).filter((g) => !TODO_HIDDEN.has(g.key)))
    if (inbox.error) return
    const list = inbox.data?.items || []
    setItems(list)
    setUnread(Number(inbox.data?.unread || 0))
    setMore(list.length >= 40)
    const ids = new Set(list.map((n) => n.id))
    if (known.current) {
      const fresh = list.filter((n) => !n.read && !known.current.has(n.id))
      if (fresh.length) {
        chime({ urgent: fresh.some((n) => n.tone === 'urgent') })
        // With phone alerts on, the phone itself announces it; don't double up.
        if (!pushRef.current) notify(fresh[0], (n) => goRef.current(n))
      }
    }
    known.current = ids
  }
  const loadMore = async () => {
    const last = items[items.length - 1]
    if (!last) return
    const { data } = await supabase.rpc('notif_list', { p_limit: 40, p_before: last.at })
    const next = data?.items || []
    setItems((list) => [...list, ...next.filter((n) => !list.some((x) => x.id === n.id))])
    setMore(next.length >= 40)
  }
  useEffect(() => {
    load()
    const t = setInterval(load, 60000)
    clearPhoneAlerts()
    const wake = () => { if (document.visibilityState === 'visible') { load(); clearPhoneAlerts() } }
    document.addEventListener('visibilitychange', wake)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', wake) }
  }, [])
  // A phone alert that stood for several things opens the bell (?bell=1).
  useEffect(() => {
    if (new URLSearchParams(location.search).get('bell') === '1') { setOpen(true); setView('inbox'); load() }
  }, [location.search])
  useEffect(() => {
    const away = (e) => { if (open && box.current && !box.current.contains(e.target)) setOpen(false) }
    document.addEventListener('mousedown', away)
    return () => document.removeEventListener('mousedown', away)
  }, [open])

  const todoTotal = groups.reduce((t, g) => t + Number(g.count || 0), 0)
  const urgent = items.some((n) => !n.read && n.tone === 'urgent')

  const readAll = async () => {
    setItems((list) => list.map((x) => ({ ...x, read: true }))); setUnread(0)
    await supabase.rpc('notif_read', { p_ids: null })
    clearPhoneAlerts()
  }
  const remove = async (n) => {
    setItems((list) => list.filter((x) => x.id !== n.id))
    if (!n.read) setUnread((u) => Math.max(0, u - 1))
    await supabase.rpc('notif_delete', { p_ids: [n.id] })
  }
  const removeRead = async () => {
    const ids = items.filter((x) => x.read).map((x) => x.id)
    if (!ids.length) return
    setItems((list) => list.filter((x) => !x.read))
    await supabase.rpc('notif_delete', { p_ids: ids })
  }

  return (
    <div className="bell-wrap" ref={box}>
      <button className={`bell ${urgent ? 'urgent' : ''}`}
        onClick={() => { const next = !open; setOpen(next); setView('inbox'); if (next) { load(); clearPhoneAlerts() } }}
        aria-label={unread > 0 ? `${unread} unread notification${unread === 1 ? '' : 's'}` : 'Notifications'}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 8-3 8h18s-3-1-3-8" /><path d="M13.7 21a2 2 0 0 1-3.4 0" />
        </svg>
        {unread > 0 && <span className="bell-count">{unread > 99 ? '99+' : unread}</span>}
      </button>

      {offer && !open && (
        <div className="bell-offer" role="dialog" aria-label="Turn on alerts">
          <strong>Get alerts on this {/Android|iPhone|iPad/i.test(navigator.userAgent) ? 'phone' : 'device'}?</strong>
          <span>A sound and a notification when an order or anything else needs you, even with ZaMarket closed.</span>
          <div className="btn-row">
            <button className="btn sm primary" disabled={pushBusy} onClick={turnOn}>{pushBusy ? 'Turning on…' : 'Turn on alerts'}</button>
            <button className="btn sm ghost" onClick={() => { markAsked(); setOffer(false) }}>Not now</button>
          </div>
        </div>
      )}

      {open && (
        <div className="bell-panel">
          <div className="bell-head">
            <span className="bell-title">
              <strong>{view === 'settings' ? 'Alerts' : 'Notifications'}</strong>
              {view !== 'settings' && <em>{unread > 0 ? `${unread} unread` : 'All read'}</em>}
            </span>
            <span className="bell-actions">
              {view === 'inbox' && unread > 0 && <button type="button" className="bell-link" onClick={readAll}>Mark all read</button>}
              {view === 'inbox' && items.some((x) => x.read) && <button type="button" className="bell-link" onClick={removeRead}>Delete read</button>}
              <button type="button" className="bell-gear" aria-label={view === 'settings' ? 'Back' : 'Alert settings'} onClick={() => setView(view === 'settings' ? 'inbox' : 'settings')}>
                {view === 'settings'
                  ? <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M15 6l-6 6 6 6" /></svg>
                  : <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></svg>}
              </button>
            </span>
          </div>

          {view !== 'settings' && (
            <div className="bell-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={view === 'inbox'} className={view === 'inbox' ? 'on' : ''} onClick={() => setView('inbox')}>Notifications{unread > 0 ? ` (${unread})` : ''}</button>
              <button type="button" role="tab" aria-selected={view === 'todo'} className={view === 'todo' ? 'on' : ''} onClick={() => setView('todo')}>To do{todoTotal > 0 ? ` (${todoTotal})` : ''}</button>
            </div>
          )}

          {view === 'settings' ? (
            <div className="bell-settings">
              <label className="bell-switch">
                <span><strong>Phone alerts</strong><small>{pushOn ? 'On for this device, even with ZaMarket closed. Tapping one opens that exact item.' : 'Get a notification with your phone’s sound.'}</small></span>
                <input type="checkbox" role="switch" checked={pushOn} disabled={pushBusy || !(pushSupported() || canNotify())} onChange={togglePush} />
              </label>
              <label className="bell-switch">
                <span><strong>Sound in the dashboard</strong><small>A short chime while ZaMarket is open.</small></span>
                <input type="checkbox" role="switch" checked={sound} onChange={() => { const v = !sound; setSound(v); setSoundOn(v); if (v) { unlock(); chime() } }} />
              </label>
              <label className="bell-switch">
                <span><strong>Emails</strong><small>The important ones: new orders, enquiries, buyer requests, applications, payout requests, failed jobs.</small></span>
                <input type="checkbox" role="switch" checked={emailOn} onChange={toggleEmail} />
              </label>
              {pushNote && <p className="bell-note">{pushNote}</p>}
              <p className="bell-note">Phone alerts use your phone’s own notification sound. If you hear nothing, check that notifications for your browser are not muted in the phone’s settings.</p>
            </div>
          ) : view === 'inbox' ? (
            items.length === 0 ? (
              <div className="bell-clear"><span aria-hidden>✓</span><p>No notifications. New ones will show here.</p></div>
            ) : (
              <ul className="bell-list">
                {items.map((n) => (
                  <li key={n.id} className={`bell-note-row ${n.read ? 'read' : 'unread'} ${n.tone}`}>
                    <button type="button" className="bell-note-main" onClick={() => go(n)}>
                      <span className="bell-dot" aria-hidden />
                      <span className="bell-text">
                        <strong>{n.title}</strong>
                        {n.body && <span className="bell-body">{n.body}</span>}
                        <time className="tiny muted" dateTime={n.at} title={exactTime(n.at)}>{whenText(n.at)}</time>
                      </span>
                    </button>
                    <button type="button" className="bell-x" aria-label={`Delete: ${n.title}`} onClick={() => remove(n)}>×</button>
                  </li>
                ))}
                {more && <li><button type="button" className="bell-link bell-more" onClick={loadMore}>Show older</button></li>}
              </ul>
            )
          ) : groups.length === 0 ? (
            <div className="bell-clear"><span aria-hidden>✓</span><p>Nothing waiting. Everything is handled.</p></div>
          ) : (
            <ul className="bell-list">
              {groups.map((g) => (
                <li key={g.key}>
                  <Link to={g.link} onClick={() => setOpen(false)} className={`bell-item ${g.tone}`}>
                    <span className="bell-n">{g.count}</span>
                    <span className="bell-text">
                      <strong>{g.label}</strong>
                      <span className="tiny muted">
                        {g.amount != null && Number(g.amount) > 0 ? money(g.amount) : ''}
                        {g.amount != null && Number(g.amount) > 0 && g.oldest ? ' · ' : ''}
                        {g.oldest ? `oldest waiting ${agoShort(g.oldest)}` : ''}
                      </span>
                    </span>
                    <span aria-hidden>›</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  )
}
