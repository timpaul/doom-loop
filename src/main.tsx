import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { HashRouter } from 'react-router-dom'
import './index.css'
import './App.css'
import App from './App.tsx'
import { AppProvider } from './state/AppContext'
import { EmbedPlayer } from './components/EmbedPlayer'

const isEmbedRoute = window.location.hash.startsWith('#/embed/');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isEmbedRoute ? (
      <EmbedPlayer />
    ) : (
      <HashRouter>
        <AppProvider>
          <App />
        </AppProvider>
      </HashRouter>
    )}
  </StrictMode>,
)
