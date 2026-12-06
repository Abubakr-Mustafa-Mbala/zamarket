import { lazy, Suspense } from 'react'

// The share sheet draws posters and QR codes, which is heavy. Public pages
// use this wrapper so all of that loads only when the page has opened.
const ShareProduct = lazy(() => import('./ShareProduct'))

export default function ShareProductLazy(props) {
  return <Suspense fallback={null}><ShareProduct {...props} /></Suspense>
}
