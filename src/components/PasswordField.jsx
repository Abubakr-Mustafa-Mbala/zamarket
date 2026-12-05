import { forwardRef, useState } from 'react'

// A password box people can actually use: an eye to see what they typed, a
// warning when Caps Lock is on, and nothing that blocks pasting (password
// managers and copy-paste both work).
const PasswordField = forwardRef(function PasswordField({ id, label, value, onChange, autoComplete = 'current-password', hint, ...rest }, ref) {
  const [shown, setShown] = useState(false)
  const [caps, setCaps] = useState(false)
  const checkCaps = (e) => { if (typeof e.getModifierState === 'function') setCaps(e.getModifierState('CapsLock')) }
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="pw-wrap">
        <input
          ref={ref}
          id={id}
          className="input"
          type={shown ? 'text' : 'password'}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={checkCaps}
          onKeyUp={checkCaps}
          onBlur={() => setCaps(false)}
          autoComplete={autoComplete}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          aria-describedby={`${id}-caps`}
          {...rest}
        />
        <button type="button" className="pw-eye" onClick={() => setShown((s) => !s)}
          aria-label={shown ? 'Hide password' : 'Show password'} aria-pressed={shown}>
          {shown ? (
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A9.8 9.8 0 0 1 12 5c5 0 9 4.5 10 7-.4 1-1.3 2.4-2.6 3.7M6.6 6.6C4.4 8 2.9 10.1 2 12c1 2.5 5 7 10 7 1.9 0 3.6-.6 5-1.5" /></svg>
          ) : (
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"><path d="M2 12c1-2.5 5-7 10-7s9 4.5 10 7c-1 2.5-5 7-10 7S3 14.5 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
          )}
        </button>
      </div>
      <div id={`${id}-caps`} className="hint" aria-live="polite">{caps ? 'Caps Lock is on.' : hint || ''}</div>
    </div>
  )
})

export default PasswordField
