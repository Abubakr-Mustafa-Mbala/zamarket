import React from 'react'
import ReactDOM from 'react-dom/client'
import { startTrimOnShow } from './lib/trimOnShow.js'
import { watchForUpdates } from './lib/staleReload.js'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './lib/auth'
import { CartProvider } from './lib/cart'
import { SavedProvider } from './lib/saved'
import { ToastProvider } from './components/ui'
import { sweepOnBoot } from './lib/recover'
import './styles.css'
import './premium.css'
import './refinements.css'
import './giveaway-premium.css'
import './studio-premium.css'
import './ai-blog.css'
import './journal-editorial.css'
import './journal-v2.css'
import './clean.css'
import './shop-dark-auto.css'
import './dark-shop.css'
import './questions.css'
import './light-theme.css'
import './home-rows.css'
import './home-hero.css'
import { installPhotoFallback } from './lib/img'

// Clear out anything an older version of the site left behind in this browser.
// We cache nothing ourselves, so whatever is in there is wreckage.
sweepOnBoot()

startTrimOnShow()
watchForUpdates()
installPhotoFallback()

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <SavedProvider><CartProvider>
          <ToastProvider>
            <App />
          </ToastProvider>
        </CartProvider></SavedProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
)

// The instant first screen in index.html (logo, header and grey tiles) shows
// while the app loads. It fades out once the app has drawn its first frame.
requestAnimationFrame(() => requestAnimationFrame(() => {
  const boot = document.getElementById('boot')
  if (!boot) return
  boot.style.opacity = '0'
  setTimeout(() => boot.remove(), 220)
}))
