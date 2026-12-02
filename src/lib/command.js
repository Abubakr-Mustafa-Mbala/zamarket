// The command centre's arithmetic, kept apart from the screen so it can be tested.

// Two lanes through the machine: businesses (ABM) and buyers (inquiries → leads).
export function flowStages(accounts, leads, inquiries) {
  const a = (list) => accounts.filter((x) => list.includes(x.stage)).length
  const l = (list) => leads.filter((x) => list.includes(x.stage)).length
  return [
    {
      key: 'business', name: 'Businesses', icon: 'handshake',
      stages: [
        { key: 'found', label: 'Found', n: a(['discovered', 'researched', 'approved', 'channel_verified']), to: '/admin/marketing/abm' },
        { key: 'ready', label: 'Message ready', n: a(['message_ready', 'outreach_approved']), to: '/admin/marketing/abm' },
        { key: 'contacted', label: 'Contacted', n: a(['sent', 'follow_up']), to: '/admin/marketing/abm' },
        { key: 'talking', label: 'Talking', n: a(['replied', 'meeting', 'proposal']), to: '/admin/marketing/abm' },
        { key: 'won', label: 'Customers', n: a(['won']), to: '/admin/marketing/abm' },
      ],
    },
    {
      key: 'buyers', name: 'Buyers', icon: 'users',
      stages: [
        { key: 'inquiries', label: 'Inquiries (14 days)', n: inquiries, to: '/admin/marketing/inquiries' },
        { key: 'new', label: 'New leads', n: l(['new']), to: '/admin/marketing/leads' },
        { key: 'contacted', label: 'Contacted', n: l(['contacted']), to: '/admin/marketing/leads' },
        { key: 'engaged', label: 'Interested', n: l(['engaged']), to: '/admin/marketing/leads' },
        { key: 'won', label: 'Customers', n: l(['won']), to: '/admin/marketing/leads' },
      ],
    },
  ]
}

// Inquiries by channel: the top four keep their own colour slot, the rest fold into "Other".
export function channelShares(channels) {
  const rows = (channels || []).map((c) => ({ channel: c.channel, n: Number(c.inquiries || 0) })).filter((c) => c.n > 0).sort((x, y) => y.n - x.n)
  const total = rows.reduce((t, c) => t + c.n, 0)
  if (!total) return []
  const top = rows.slice(0, 4)
  const rest = rows.slice(4).reduce((t, c) => t + c.n, 0)
  const out = top.map((c, i) => ({ ...c, slot: i + 1 }))
  if (rest) out.push({ channel: 'other', n: rest, slot: 5 })
  return out.map((c) => ({ ...c, pct: (c.n / total) * 100 }))
}

// A job's state in plain words.
export function jobState(j, now = Date.now()) {
  if (!j.enabled) return { key: 'off', label: 'Switched off' }
  if (j.running_until && Date.parse(j.running_until) > now && j.last_status === 'running') return { key: 'running', label: 'Running now' }
  if (j.last_status === 'failed' || j.last_status === 'timeout') return { key: 'failed', label: j.last_status === 'timeout' ? 'Timed out' : 'Failed' }
  if (j.last_status === 'skipped') return { key: 'waiting', label: 'Waiting for setup' }
  if (j.last_ok_at) return { key: 'ok', label: `Done ${ago(j.last_ok_at, now)}` }
  return { key: 'waiting', label: 'Not run yet' }
}

const ago = (iso, now) => {
  const m = Math.max(1, Math.round((now - Date.parse(iso)) / 60000))
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return `${Math.round(h / 24)} d ago`
}

export function greeting(d = new Date()) {
  const h = d.getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

// A round top for a chart axis: 1, 2, 5, 10, 20, 50…
export function niceMax(v) {
  const x = Math.max(1, Number(v) || 0)
  const p = 10 ** Math.floor(Math.log10(x))
  for (const m of [1, 2, 5, 10]) if (x <= m * p) return m * p
  return 10 * p
}
