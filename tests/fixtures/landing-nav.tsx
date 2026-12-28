import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { LandingPage } from '../../src/pages/LandingPage'

createRoot(document.getElementById('root')!).render(
  <MemoryRouter>
    <LandingPage />
  </MemoryRouter>
)
