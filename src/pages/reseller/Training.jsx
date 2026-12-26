import { useState } from 'react'
import { useAuth } from '../../lib/auth'

// Training is NOT in ZaMarket.
//
// Affiliates are trained in Al-Halaqa Academy, which is its own system. The
// nine lessons, the recorded sessions and the Q&A that used to live on this
// page have been removed on purpose — ZaMarket's job is the selling, the
// links and the money, and teaching belongs where the teaching already
// happens. This page is only the door: it tells an affiliate where training
// is and sends them there.
//
// The link comes from the training_url setting (Settings → Vendors and
// affiliates). If it is empty, nothing is linked — an affiliate is told the
// team will send details rather than being dropped on a dead page.
export default function Training() {
  const { settings, profile } = useAuth()
  const code = String(profile?.partner?.academy_code || '').trim()
  const raw = String(settings?.training_url || '').trim()

  // Only an external https address is ever linked from here. Anything else is
  // treated as not set, so a bad or unsafe value can never become a link.
  let origin = ''
  try {
    const url = new URL(raw)
    if (url.protocol === 'https:' && !url.username && !url.password) origin = url.origin
  } catch { origin = '' }

  // The academy code is the affiliate's own Al-Halaqa student link code (32
  // letters and numbers). Al-Halaqa's "Have a code" box only takes a class
  // join code (6 characters), so this code is never typed there: it opens the
  // affiliate's own place through Al-Halaqa's personal link, /s/<code>.
  const personal = origin && /^[A-Za-z0-9]{24,64}$/.test(code) ? `${origin}/s/${code}` : ''

  return (
    <div className="stack">
      <div className="page-head">
        <div>
          <h1>Affiliate Academy</h1>
          <p>Practical training for promoting real products and following up with customers.</p>
        </div>
      </div>

      <div className="card stack-sm">
        <h2>Your training is in Al-Halaqa</h2>
        <p>
          Al-Halaqa is our academy, where the affiliate course runs. Keep using
          ZaMarket for the selling itself: your link, the products and your earnings.
        </p>
        {personal
          ? (
            <>
              <ol className="academy-steps small">
                <li>Tap <strong>Open my Academy</strong> below. It opens your own place in the course, with no code to type.</li>
                <li>Start with the first lesson and work through in order.</li>
                <li>Using another phone, or the Al-Halaqa app? Copy your Academy link and open it there, or paste it into the app's "Have a code" box and tap Join.</li>
              </ol>
              <div className="btn-row">
                <a className="btn primary" href={personal} target="_blank" rel="noopener noreferrer">Open my Academy</a>
                <CopyLink link={personal} />
              </div>
              <p className="small muted">
                This link is yours alone, so keep it to yourself. Your ZaMarket
                password is never shared with the Academy.
              </p>
            </>
          )
          : code
            ? (
              <p className="small muted">
                The Academy link has not been added yet. The team will send it to you.
              </p>
            )
            : (
              <p className="small muted">
                Your Academy place is not ready yet. The team creates it after approval and your
                button appears here. If you have been approved and see no button, ask on the
                support number in the footer.
              </p>
            )}
      </div>

      <div className="card stack-sm">
        <h2>Putting learning into practice</h2>
        <p>Choose a product that fits the people you want to reach. Read its real description, check its listed price and seller, and create a clear, honest promotion that sends interested buyers to the product page.</p>
        <p className="small muted">Your earning opportunities depend on eligible completed sales and the published commission terms. Training does not guarantee an income.</p>
      </div>
    </div>
  )
}

// Copies the affiliate's own Academy link, to open it on another phone.
function CopyLink({ link }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); setCopied(true); setTimeout(() => setCopied(false), 1800) } catch { setCopied(false) }
  }
  return (
    <button type="button" className="btn" onClick={copy}>{copied ? 'Copied' : 'Copy my Academy link'}</button>
  )
}
