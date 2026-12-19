import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import ManagerDay from '../admin/ManagerDay'
import '../../office.css'

// "My day": the Marketing Manager's checklist on its own page. The live
// counts (orders, questions, calls, new partners) come from manager_today.
export default function MyDay() {
  const { profile } = useAuth()
  const { data: o } = useData(async () => {
    const [{ data }, { data: biz }] = await Promise.all([supabase.rpc('manager_today'), supabase.rpc('call_list_today', { p_limit: 40 })])
    return { ...(data || {}), bizCalls: (biz?.calls || []).length }
  }, [])
  const firstName = (profile?.full_name || '').split(' ')[0]
  const orders = o?.new_orders || []
  const calls = o?.calls || []
  const live = {
    orders: orders.length,
    unconfirmed: orders.filter((r) => !r.confirmed).length,
    questions: Number(o?.questions) || 0,
    calls: calls.length,
    callNames: calls.slice(0, 4).map((c) => String(c.name || '').split(' ')[0]).join(', ') + (calls.length > 4 ? '…' : ''),
    welcome: (o?.welcome || []).filter((w) => !w.welcomed).length,
    bizCalls: Number(o?.bizCalls) || 0,
  }
  return <div className="office md-page"><ManagerDay live={live} founderPhone={o?.founder_phone || '0961890260'} firstName={firstName} /></div>
}
