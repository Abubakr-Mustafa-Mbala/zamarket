// When a new version of the site goes live, files from the old version are
// removed. A page opened before the update then fails to load a part it
// needs ("Failed to fetch dynamically imported module"). The fix is simply to
// reload onto the new version; this does it once, quietly.
export const isStale = (e) => /dynamically imported module|Importing a module script failed|error loading dynamically|Loading chunk|preload CSS/i.test(String(e?.message || e))

export function reloadForUpdate() {
  try {
    const last = Number(sessionStorage.getItem('zm-stale-reload') || 0)
    if (Date.now() - last < 30000) return false // already tried just now: don't loop
    sessionStorage.setItem('zm-stale-reload', String(Date.now()))
  } catch { /* private mode: still reload */ }
  window.location.reload()
  return true
}

export function watchForUpdates() {
  if (typeof window === 'undefined') return
  window.addEventListener('vite:preloadError', (e) => { if (reloadForUpdate()) e.preventDefault() })
  window.addEventListener('unhandledrejection', (e) => { if (isStale(e.reason)) reloadForUpdate() })
}
