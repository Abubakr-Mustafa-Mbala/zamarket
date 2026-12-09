// Car posts: everything ready for the Facebook car groups and Marketplace,
// where Zambian car buyers look. Each car has its post written (with a
// tagged link, so visits from Facebook are counted), a version for TikTok and
// Instagram, and the groups to post in. You do the posting.
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../../lib/supabase'
import { useData } from '../../lib/useData'
import { useAuth } from '../../lib/auth'
import { Loading, Empty, useToast } from '../../components/ui'
import { vehicleOf, vehiclePostText, vehicleTitle } from '../../lib/vehicle'
import { tagLink } from '../../lib/channel'
import { forBioApps } from '../../lib/captionFor'
import { money } from '../../lib/format'

const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Lusaka' })
const readPosted = () => { try { return JSON.parse(localStorage.getItem('zm-car-posted') || '{}') } catch { return {} } }

export default function CarPosts() {
  const toast = useToast()
  const { settings, isFounder } = useAuth()
  const [posted, setPosted] = useState(readPosted)
  const [groups, setGroups] = useState(() => (Array.isArray(settings?.car_post_groups) ? settings.car_post_groups.join('\n') : ''))
  const [editing, setEditing] = useState(false)
  const { data, error, loading } = useData(async () => {
    const { data: d, error: e } = await supabase.from('public_products').select('*').eq('offering_type', 'vehicle').eq('status', 'published').order('created_at', { ascending: false }).limit(60)
    if (e) throw e
    return d || []
  }, [])
  if (loading && !data) return <Loading />
  if (error) return <Empty title="Could not load the cars">{error}</Empty>
  const list = (data || []).slice().sort((a, b) => String(posted[a.id] || '').localeCompare(String(posted[b.id] || '')))
  const groupList = groups.split('\n').map((x) => x.trim()).filter(Boolean)
  const copy = async (text, what) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied`) } catch { toast('Could not copy') } }
  const mark = (id) => { const next = { ...posted, [id]: today() }; setPosted(next); try { localStorage.setItem('zm-car-posted', JSON.stringify(next)) } catch { /* private mode */ } }
  const saveGroups = async () => {
    const value = groupList
    const { error: e } = await supabase.from('settings').upsert({ key: 'car_post_groups', value })
    if (e) return toast(e.message)
    setEditing(false); toast('Groups saved')
  }
  const postedToday = Object.values(posted).filter((d) => d === today()).length
  return (
    <div className="stack">
      <div className="card calls-head">
        <p className="muted small" style={{ margin: 0, maxWidth: 560 }}>Post three cars a day: the ones posted longest ago come first. Make a Photo tour video for each in Video maker and add it to the post.</p>
        <div className="calls-score"><b>{postedToday}</b><span>of 3 posted today</span></div>
      </div>
      <div className="card stack-sm">
        <div className="between"><b>Groups to post in</b>{isFounder && <button type="button" className="btn sm" onClick={() => (editing ? saveGroups() : setEditing(true))}>{editing ? 'Save' : 'Edit'}</button>}</div>
        {editing
          ? <textarea rows={5} value={groups} onChange={(e) => setGroups(e.target.value)} placeholder={'One per line: the group\'s link, e.g.\nhttps://www.facebook.com/groups/…'} />
          : groupList.length
            ? <div className="calls-actions">{groupList.map((g, i) => <a key={g} className="btn sm" href={g} target="_blank" rel="noreferrer">Group {i + 1}</a>)}<a className="btn sm" href="https://www.facebook.com/marketplace/create/vehicle" target="_blank" rel="noreferrer">Marketplace</a></div>
            : <p className="small muted">No groups saved yet. {isFounder ? 'Tap Edit and paste the links of the Lusaka car groups you are in, one per line.' : 'Ask the founder to add them.'}</p>}
      </div>
      {list.length === 0 && <Empty title="No cars listed">Add cars in Vehicles first.</Empty>}
      {list.map((p) => {
        const v = vehicleOf(p)
        const link = tagLink(`https://zamarket.shop/p/${p.slug}`, 'facebook')
        const post = vehiclePostText(p, v, link)
        const last = posted[p.id]
        return (
          <article key={p.id} className="card carpost">
            {p.images?.[0] && <img src={p.images[0]} alt="" />}
            <div className="stack-sm">
              <div>
                <h3>{vehicleTitle(v, p.name)}</h3>
                <p className="muted small">{Number(p.price) > 0 ? money(p.price) : 'Price on request'} · {last ? (last === today() ? 'posted today' : `last posted ${last}`) : 'not posted yet'}</p>
              </div>
              <pre className="carpost-text">{post}</pre>
              <div className="calls-actions">
                <button type="button" className="btn primary" onClick={() => copy(post, 'Facebook post')}>Copy for Facebook</button>
                <button type="button" className="btn" onClick={() => copy(forBioApps(post), 'TikTok / Instagram post')}>Copy for TikTok / Instagram</button>
                <Link className="btn" to="/admin/videos">Make the video</Link>
                <button type="button" className="btn" onClick={() => mark(p.id)}>{last === today() ? 'Posted ✓' : 'Mark posted'}</button>
              </div>
            </div>
          </article>
        )
      })}
    </div>
  )
}
