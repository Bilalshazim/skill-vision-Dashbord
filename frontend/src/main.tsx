import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './globals.css'
import App from './App.tsx'
import { removeObsoleteBrowserPreferences } from './lib/browser-cleanup'
import { installTranslationGuard } from './lib/translation-guard'

// Prima di React: la traduzione del browser non deve far cadere le pagine al cambio di rotta.
installTranslationGuard()
removeObsoleteBrowserPreferences()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
