export const MENU_CLOSE_DELAY_MS = 180

export function isHoverPointer(pointerType) {
  return pointerType === 'mouse' || pointerType === 'pen'
}

export function createMenuInteraction({
  onOpenChange,
  closeDelayMs = MENU_CLOSE_DELAY_MS,
  schedule = setTimeout,
  cancel = clearTimeout,
}) {
  let closeTimer = null
  let updateOpenState = onOpenChange

  function cancelClose() {
    if (closeTimer !== null) {
      cancel(closeTimer)
      closeTimer = null
    }
  }

  function dismiss() {
    cancelClose()
    updateOpenState(false)
  }

  function open() {
    cancelClose()
    updateOpenState(true)
  }

  return {
    pointerEnter(pointerType) {
      if (!isHoverPointer(pointerType)) return
      open()
    },
    pointerLeave(pointerType, focusWithin = false) {
      if (!isHoverPointer(pointerType) || focusWithin) return
      cancelClose()
      closeTimer = schedule(() => {
        closeTimer = null
        updateOpenState(false)
      }, closeDelayMs)
    },
    focusLeave(pointerWithin) {
      if (!pointerWithin) dismiss()
    },
    outsidePointerDown() {
      dismiss()
    },
    open,
    setOnOpenChange(callback) {
      updateOpenState = callback
    },
    dismiss,
    dispose: cancelClose,
  }
}
