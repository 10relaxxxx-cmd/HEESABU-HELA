import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useHoverDismiss } from '../../src/hooks/useHoverDismiss'

export function HoverMenuFixture() {
  const [active, setActive] = useState<'account' | 'notifications' | null>(null)
  const accountOpen = active === 'account'
  const notificationsOpen = active === 'notifications'
  const account = useHoverDismiss(accountOpen, (open) => {
    setActive((current) => open ? 'account' : current === 'account' ? null : current)
  })
  const notifications = useHoverDismiss(notificationsOpen, (open) => {
    setActive((current) => open ? 'notifications' : current === 'notifications' ? null : current)
  })

  return (
    <div className="flex gap-4">
      <div
        ref={account.rootRef}
        onPointerEnter={account.onPointerEnter}
        onPointerLeave={account.onPointerLeave}
        onBlur={account.onBlur}
        onKeyDown={account.onKeyDown}
      >
        <button
          ref={account.triggerRef}
          type="button"
          aria-haspopup="menu"
          aria-expanded={accountOpen}
          aria-controls="fixture-menu"
          onClick={() => setActive((current) => current === 'account' ? null : 'account')}
        >
          Account menu
        </button>
        {accountOpen && (
          <div id="fixture-menu" role="menu" aria-label="Account options">
            <button role="menuitem" type="button" onClick={() => setActive(null)}>Settings</button>
            <button role="menuitem" type="button" onClick={() => setActive(null)}>Subscription</button>
          </div>
        )}
      </div>
      <div
        ref={notifications.rootRef}
        onPointerEnter={notifications.onPointerEnter}
        onPointerLeave={notifications.onPointerLeave}
        onBlur={notifications.onBlur}
        onKeyDown={notifications.onKeyDown}
      >
        <button
          ref={notifications.triggerRef}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={notificationsOpen}
          aria-controls="fixture-notifications"
          onClick={() => setActive((current) => current === 'notifications' ? null : 'notifications')}
        >
          Notifications
        </button>
        {notificationsOpen && (
          <div id="fixture-notifications" role="dialog" aria-label="Notifications">Notification panel</div>
        )}
      </div>
    </div>
  )
}

createRoot(document.getElementById('root')!).render(<HoverMenuFixture />)
