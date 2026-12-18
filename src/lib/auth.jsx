import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import { supabase } from './supabase'
import { CodeScreen } from '../components/TwoStep'

const Ctx = createContext(null)

// Stable session handling: we never redirect until the initial session check has finished,
// and the profile is loaded before role-gated routes render. This is what prevents the
// "logs in then bounces back to login" bug.
export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [settings, setSettings] = useState({})
  const [loading, setLoading] = useState(true)
  const profileId = useRef(null)
  const [advanced, setAdvancedState] = useState(() => localStorage.getItem('zm-advanced') === '1')

  const [expired, setExpired] = useState(false)
  // Two-step sign-in: this account has an authenticator app set up, but this
  // session has not entered a code yet. The site waits on the code screen.
  const [needsCode, setNeedsCode] = useState(false)

  // When a computer sleeps, the sign-in token can expire. Try to renew it quietly
  // before deciding anything is wrong with the account.
  const loadProfile = useCallback(async (userId) => {
    profileId.current = userId || null
    if (!userId) { setProfile(null); return }
    let { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
    if (error && /jwt|expired|401/i.test(error.message || '')) {
      const { data: renewed } = await supabase.auth.refreshSession()
      if (renewed?.session) {
        setSession(renewed.session)
        setExpired(false)
        ;({ data } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle())
      } else {
        setExpired(true)
        return
      }
    } else if (error) {
      setExpired(true)
      return
    }
    setExpired(false)
    setProfile(data || null)
    if (data && data.role === 'marketing') {
      // The Marketing Manager may also run their own store: keep it at hand
      // so they can switch between the two workspaces.
      const { data: rows } = await supabase.from('vendors').select('*').eq('user_id', userId).order('created_at')
      const store = (rows || []).find((x) => x.status === 'approved') || (rows || [])[0] || null
      if (store) setProfile({ ...data, store })
    }
    if (data && ['vendor', 'reseller'].includes(data.role)) {
      const table = data.role === 'vendor' ? 'vendors' : 'resellers'
      // The approved row first, so an old duplicate can never lock someone out.
      const { data: rows } = await supabase.from(table).select('*').eq('user_id', userId).order('created_at')
      const p = (rows || []).find((x) => x.status === 'approved') || (rows || [])[0] || null
      setProfile({ ...data, partner: p })
    }
  }, [])

  const loadSettings = useCallback(async () => {
    const { data } = await supabase.from('settings').select('key,value')
    if (data) setSettings(Object.fromEntries(data.map((s) => [s.key, s.value])))
  }, [])

  useEffect(() => {
    let alive = true
    supabase.auth.getSession().then(async ({ data }) => {
      if (!alive) return
      setSession(data.session)
      try {
        await loadProfile(data.session?.user?.id)
        // Settings load for everyone, signed in or not. Row security decides what
        // a shopper may see (currency, delivery, whether verification is live);
        // without this an anonymous shopper gets none of it and the shop falls
        // back to the wrong delivery wording.
        await loadSettings()
      } finally { if (alive) setLoading(false) }
    }, () => { if (alive) setLoading(false) })
    const { data: sub } = supabase.auth.onAuthStateChange((event, s) => {
      if (!alive) return
      setSession(s)
      // Never wait on other Supabase calls inside this callback: Supabase holds a
      // lock while it runs, so awaiting them here can hang the app for good
      // (it showed as an endless loading screen after the computer slept).
      // The work runs just after the callback returns instead.
      if (event === 'SIGNED_IN' && s?.user?.id !== profileId.current) {
        // A new user just signed in: hold route guards until their profile is loaded.
        setLoading(true)
        setTimeout(async () => {
          try { await loadProfile(s?.user?.id); await loadSettings() } finally { if (alive) setLoading(false) }
        }, 0)
      } else if (event === 'USER_UPDATED') {
        setTimeout(() => { loadProfile(s?.user?.id) }, 0)
      }
      if (event === 'TOKEN_REFRESHED') setExpired(false)
      // On sign-out the private settings must go, but the public ones are
      // reloaded so the shop keeps working for the now-anonymous visitor.
      if (event === 'SIGNED_OUT') { profileId.current = null; setProfile(null); setSettings({}); setExpired(false); loadSettings() }
    })
    return () => { alive = false; sub.subscription.unsubscribe() }
  }, [loadProfile, loadSettings])

  const setAdvanced = (v) => { localStorage.setItem('zm-advanced', v ? '1' : '0'); setAdvancedState(v) }
  const signOut = () => supabase.auth.signOut()
  const refresh = () => Promise.all([loadProfile(session?.user?.id), loadSettings()])

  // A manager with a store works in one of two workspaces at a time.
  const [asStore, setAsStoreState] = useState(() => localStorage.getItem('zm-as-store') === '1')
  const hasStore = profile?.role === 'marketing' && !!profile?.store
  const setAsStore = (on) => { try { localStorage.setItem('zm-as-store', on ? '1' : '0') } catch { /* private mode */ } setAsStoreState(!!on) }
  const role = hasStore && asStore ? 'vendor' : (profile?.role || null)
  const isStaff = ['founder', 'ops', 'finance', 'delivery'].includes(role)
  const isFounder = role === 'founder'
  // The marketing manager: runs marketing, never sees money going out
  // (budgets, spend, costs, commissions, earnings). The database enforces it;
  // these flags only keep the screens tidy.
  const isMarketer = role === 'marketing'
  const seesMoney = ['founder', 'ops', 'finance'].includes(role)

  useEffect(() => {
    let alive = true
    if (!session) { setNeedsCode(false); return undefined }
    // Ask the server which phones are set up, not the copy saved in this
    // browser: a session signed in before two-step was switched on (or set
    // up from another device) would otherwise skip the code and then be
    // refused by the database.
    const check = async () => {
      try {
        const [{ data: lvl }, { data: f }] = await Promise.all([supabase.auth.mfa.getAuthenticatorAssuranceLevel(), supabase.auth.mfa.listFactors()])
        const hasPhone = (f?.totp || []).some((x) => x.status === 'verified')
        if (alive) setNeedsCode(!!lvl && lvl.currentLevel !== 'aal2' && (lvl.nextLevel === 'aal2' || hasPhone))
      } catch { /* offline: try again on the next change */ }
    }
    check()
    const onShow = () => { if (document.visibilityState === 'visible') check() }
    document.addEventListener('visibilitychange', onShow)
    return () => { alive = false; document.removeEventListener('visibilitychange', onShow) }
  }, [session])

  const codeDone = async () => {
    const { data } = await supabase.auth.refreshSession()
    if (data?.session) setSession(data.session)
    setNeedsCode(false)
    await loadProfile(data?.session?.user?.id || session?.user?.id)
  }

  // Coming back to a sleeping tab: check the session is still good.
  useEffect(() => {
    const onWake = async () => {
      if (document.visibilityState !== 'visible' || !profileId.current) return
      const { data } = await supabase.auth.getSession()
      if (!data.session) { setExpired(true); return }
      if (data.session.expires_at && data.session.expires_at * 1000 < Date.now() + 60000) {
        const { data: renewed } = await supabase.auth.refreshSession()
        if (renewed?.session) { setSession(renewed.session); setExpired(false) } else setExpired(true)
      }
    }
    document.addEventListener('visibilitychange', onWake)
    window.addEventListener('focus', onWake)
    return () => { document.removeEventListener('visibilitychange', onWake); window.removeEventListener('focus', onWake) }
  }, [])

  return (
    // One workspace, no Simple/Advanced switch: ZaMarket staff (not the
    // marketing manager) always see the full tools; the rarely used ones sit
    // under "More tools" in the menu.
    <Ctx.Provider value={{ session, user: session?.user || null, profile: hasStore && asStore ? { ...profile, partner: profile.store } : profile, role, hasStore, asStore: hasStore && asStore, setAsStore, isStaff, isFounder, isMarketer, seesMoney, settings, loading, advanced: (isStaff && !isMarketer) || advanced, setAdvanced, signOut, refresh, expired }}>
      {needsCode ? <CodeScreen onDone={codeDone} onSignOut={signOut} /> : children}
    </Ctx.Provider>
  )
}

export const useAuth = () => useContext(Ctx)
