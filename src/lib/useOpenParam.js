import { useEffect } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { openParam } from './notifications'

// Opens the item named in ?open=<id> (a notification's link) once the page's
// data has loaded, then takes the parameter off the address, so going back or
// refreshing doesn't open it again, and the same link can be opened twice.
export function useOpenParam(ready, onOpen) {
  const { search, pathname } = useLocation()
  const navigate = useNavigate()
  useEffect(() => {
    const id = openParam(search)
    if (!id || !ready) return
    onOpen(id)
    const q = new URLSearchParams(search)
    q.delete('open')
    const rest = q.toString()
    navigate({ pathname, search: rest ? `?${rest}` : '' }, { replace: true })
  }, [search, ready]) // eslint-disable-line react-hooks/exhaustive-deps
}

// Scrolls a just-opened card into view and briefly marks it.
export function focusCard(domId) {
  setTimeout(() => {
    const el = document.getElementById(domId)
    if (!el) return
    el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    el.classList.add('focus-flash')
    setTimeout(() => el.classList.remove('focus-flash'), 2600)
  }, 120)
}
