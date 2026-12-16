import { useEffect, useState } from 'react'
import { supabase } from './supabase'
import { departmentsFrom, DEFAULT_DEPARTMENTS } from './categories'

let cache = null
let shopCache = null
// One request each, however many parts of the page ask at the same moment.
let shopAsk = null
let depAsk = null

// Delivery wording customers see, taken from Settings.
export function useShopInfo() {
  const [info, setInfo] = useState(shopCache || { deliveryIncluded: false, localFee: 30 })
  useEffect(() => {
    if (shopCache) return
    let live = true
    shopAsk = shopAsk || supabase.from('settings').select('key,value').in('key', ['delivery_included', 'local_delivery_fee']).then(({ data }) => {
      const m = Object.fromEntries((data || []).map((r) => [r.key, r.value]))
      const rawFee = Number(m.local_delivery_fee ?? 30)
      shopCache = { deliveryIncluded: m.delivery_included === true || m.delivery_included === 'true', localFee: Number.isFinite(rawFee) && rawFee >= 0 ? rawFee : 30 }
      return shopCache
    }, () => { shopAsk = null; return null })
    shopAsk.then((v) => { if (live && v) setInfo(v) })
    return () => { live = false }
  }, [])
  return info
}
// Departments are set by the founders in Settings; shoppers read them too.
export function useDepartments() {
  const [list, setList] = useState(cache || departmentsFrom(null))
  useEffect(() => {
    if (cache) return
    let live = true
    depAsk = depAsk || supabase.from('settings').select('value').eq('key', 'departments').maybeSingle().then(({ data }) => {
      cache = departmentsFrom({ departments: data?.value })
      return cache
    }, () => { depAsk = null; return null })
    depAsk.then((v) => { if (live && v) setList(v) })
    return () => { live = false }
  }, [])
  return list
}
export { DEFAULT_DEPARTMENTS }

// The food department (named "Food & cakes" unless renamed): weekly lunch lives in it.
export const isFood = (name) => /food|cake|meal|lunch/i.test(name || '')
export const foodDepartment = (deps) => (deps || []).find((d) => isFood(d.name))?.name || 'Food & cakes'
