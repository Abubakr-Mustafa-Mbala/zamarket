import { useEffect, useState } from 'react'
import { supabase } from './supabase'

// For the team recording a sale by hand: which affiliate brought this phone
// number (their first order came through the affiliate, or the affiliate's
// link brought them in the last 30 days). Null when nobody did.
export function useWhoSent(phone) {
  const [who, setWho] = useState(null)
  const digits = String(phone || '').replace(/\D/g, '')
  useEffect(() => {
    if (digits.length < 9) { setWho(null); return undefined }
    let live = true
    const t = setTimeout(() => {
      supabase.rpc('who_sent', { p_phone: digits }).then(({ data, error }) => { if (live) setWho(error ? null : data || null) }, () => {})
    }, 500)
    return () => { live = false; clearTimeout(t) }
  }, [digits])
  return who
}

export const whoSentNote = (who) => !who ? '' : who.why === 'customer'
  ? `${who.name} brought this customer: their earlier order came through ${who.name}'s link. Keep them as the affiliate so they are paid.`
  : `This number came in through ${who.name}'s link recently. Keep them as the affiliate so they are paid.`
