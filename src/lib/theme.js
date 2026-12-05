import { useEffect, useState } from 'react'
import { useLocation } from 'react-router-dom'

// Light or dark for the shop. Dark is the default; a visitor's choice is
// remembered in this browser only. The admin, seller and affiliate sides
// always stay dark.
const KEY = 'zm-theme'
const EVENT = 'zm-theme-change'
const WORK_AREA = /^\/(admin|vendor|sell|marketing)(\/|$)/

export function readTheme() {
  try { return localStorage.getItem(KEY) === 'light' ? 'light' : 'dark' } catch { return 'dark' }
}

export function setTheme(t) {
  try { localStorage.setItem(KEY, t) } catch { /* private mode: still switch for this visit */ }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: t }))
}

export function useTheme() {
  const [theme, set] = useState(readTheme)
  useEffect(() => {
    const on = (e) => set(e.detail === 'light' ? 'light' : 'dark')
    window.addEventListener(EVENT, on)
    return () => window.removeEventListener(EVENT, on)
  }, [])
  return [theme, (t) => { set(t); setTheme(t) }]
}

// Puts the chosen theme on the page for shop routes, and takes it off for
// the work areas.
export function ThemeSync() {
  const { pathname } = useLocation()
  const [theme] = useTheme()
  useEffect(() => {
    const el = document.documentElement
    const light = theme === 'light' && !WORK_AREA.test(pathname)
    if (light) el.dataset.theme = 'light'
    else delete el.dataset.theme
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', light ? '#ffffff' : '#0c0e16')
  }, [theme, pathname])
  return null
}
