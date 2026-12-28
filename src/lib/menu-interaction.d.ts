export const MENU_CLOSE_DELAY_MS: number
export function isHoverPointer(pointerType: string): boolean

export interface MenuInteraction {
  pointerEnter(pointerType: string): void
  pointerLeave(pointerType: string, focusWithin?: boolean): void
  focusLeave(pointerWithin: boolean): void
  outsidePointerDown(): void
  open(): void
  setOnOpenChange(callback: (open: boolean) => void): void
  dismiss(): void
  dispose(): void
}

export function createMenuInteraction(options: {
  onOpenChange: (open: boolean) => void
  closeDelayMs?: number
  schedule?: (callback: () => void, delay: number) => ReturnType<typeof setTimeout>
  cancel?: (timer: ReturnType<typeof setTimeout>) => void
}): MenuInteraction
