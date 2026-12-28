import { useEffect, useRef, useState } from 'react'
import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from 'react'
import { createMenuInteraction } from '@/lib/menu-interaction.js'

export function useHoverDismiss(open: boolean, onOpenChange: (open: boolean) => void) {
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const pointerWithinRef = useRef(false)

  const [interaction] = useState(() => createMenuInteraction({ onOpenChange }))
  useEffect(() => interaction.setOnOpenChange(onOpenChange), [interaction, onOpenChange])

  useEffect(() => () => interaction.dispose(), [interaction])

  useEffect(() => {
    if (!open) return

    function closeOutside(event: globalThis.PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) {
        interaction.outsidePointerDown()
      }
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return
      event.preventDefault()
      const hadFocus = rootRef.current?.contains(document.activeElement) ?? false
      interaction.dismiss()
      if (hadFocus) triggerRef.current?.focus()
    }

    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('keydown', closeOnEscape)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('keydown', closeOnEscape)
    }
  }, [interaction, open])

  function onPointerEnter(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
      pointerWithinRef.current = true
    }
    interaction.pointerEnter(event.pointerType)
  }

  function onPointerLeave(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === 'mouse' || event.pointerType === 'pen') {
      pointerWithinRef.current = false
    }
    const activeElement = document.activeElement
    const focusWithin = activeElement !== triggerRef.current && (rootRef.current?.contains(activeElement) ?? false)
    interaction.pointerLeave(event.pointerType, focusWithin)
  }

  function onBlur(event: ReactFocusEvent<HTMLDivElement>) {
    const nextTarget = event.relatedTarget
    if (nextTarget instanceof Node && rootRef.current?.contains(nextTarget)) return
    interaction.focusLeave(pointerWithinRef.current)
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const menu = rootRef.current?.querySelector<HTMLElement>('[role="menu"]')
    const isMenuTrigger = event.target === triggerRef.current && triggerRef.current?.getAttribute('aria-haspopup') === 'menu'
    if (!menu && !(isMenuTrigger && !open)) return

    const items = menu
      ? [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)')]
      : []
    let nextIndex = -1
    const activeIndex = items.indexOf(document.activeElement as HTMLElement)

    if (event.key === 'ArrowDown') nextIndex = items.length ? (activeIndex + 1) % items.length : 0
    else if (event.key === 'ArrowUp') nextIndex = items.length ? activeIndex < 0 ? items.length - 1 : (activeIndex - 1 + items.length) % items.length : 0
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = items.length - 1
    else return

    event.preventDefault()
    if (!open) interaction.open()
    window.requestAnimationFrame(() => {
      const currentMenu = rootRef.current?.querySelector<HTMLElement>('[role="menu"]')
      const currentItems = currentMenu
        ? [...currentMenu.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"]):not(:disabled)')]
        : []
      currentItems[nextIndex]?.focus()
    })
  }

  function closeAndFocus() {
    interaction.dismiss()
    triggerRef.current?.focus()
  }

  return {
    rootRef,
    triggerRef,
    onPointerEnter,
    onPointerLeave,
    onBlur,
    onKeyDown,
    closeAndFocus,
  }
}
