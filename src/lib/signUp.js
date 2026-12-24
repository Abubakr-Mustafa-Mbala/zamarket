// Creating an account with an email and password, for people without Google
// (many iPhone owners only have an iCloud address).
//
// The rules and messages live here, away from the form, so both places that
// offer it (the sign-in page and the join link) say exactly the same thing.

// Same length as the "choose a new password" page.
export const MIN_PASSWORD = 12

export const EMAIL_TAKEN = 'This email already has an account. Sign in instead. If you made it with Google, use Continue with Google.'

// A Gmail address always has a Google account behind it, and Google can
// recover it. So Gmail goes through Google; every other email may use a password.
export const isGmail = (email) => /@(gmail|googlemail)\.com$/i.test(String(email || '').trim())
export const USE_GOOGLE = 'This is a Gmail address, so use your Google account. There is no new password to remember.'

export function checkNewAccount({ email, password, confirm }) {
  const mail = String(email || '').trim()
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return { field: 'email', message: 'Type your full email, for example name@icloud.com.' }
  if (isGmail(mail)) return { field: 'email', message: USE_GOOGLE }
  if (String(password || '').length < MIN_PASSWORD) return { field: 'password', message: `This password is too short. Use at least ${MIN_PASSWORD} characters.` }
  if (password !== confirm) return { field: 'confirm', message: 'The two passwords are not the same. Type the second one again.' }
  return null
}

// What happened, in one word the form can act on.
//   in     signed in straight away
//   check  Supabase wants the email confirmed first
//   taken  the email already has an account
//   error  anything else, with a plain message
export function readSignUp({ data, error } = {}) {
  if (error) {
    const msg = String(error.message || '')
    const code = String(error.code || '')
    const status = Number(error.status || 0)
    if (code === 'user_already_exists' || code === 'email_exists' || /already (been )?registered|already exists/i.test(msg)) return { state: 'taken', message: EMAIL_TAKEN }
    if (status === 429 || /rate limit|too many/i.test(msg)) return { state: 'error', message: 'Too many attempts. Wait a few minutes, then try again.' }
    if (code === 'weak_password' || /password/i.test(msg)) return { state: 'error', field: 'password', message: 'This password is too easy to guess. Choose a longer or less common one.' }
    if (code === 'email_address_invalid' || /invalid.*email|email.*invalid/i.test(msg)) return { state: 'error', field: 'email', message: 'This email address was not accepted. Check the spelling.' }
    if (status === 0 || status >= 500 || /fetch|network/i.test(msg)) return { state: 'error', message: "We couldn't reach the server. Check your connection and try again." }
    return { state: 'error', message: 'We could not create the account. Try again, or message ZaMarket on WhatsApp.' }
  }
  if (data?.session) return { state: 'in' }
  // With email confirmation on, Supabase does not say "taken": it returns a
  // user with no identities instead.
  if (data?.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) return { state: 'taken', message: EMAIL_TAKEN }
  if (data?.user) return { state: 'check' }
  return { state: 'error', message: 'We could not create the account. Try again, or message ZaMarket on WhatsApp.' }
}
