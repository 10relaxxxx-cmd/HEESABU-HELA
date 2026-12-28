import assert from 'node:assert/strict'
import test from 'node:test'
import { createMenuInteraction, isHoverPointer, MENU_CLOSE_DELAY_MS } from '../src/lib/menu-interaction.js'

function createHarness(closeDelayMs = MENU_CLOSE_DELAY_MS) {
  const changes = []
  const timers = new Map()
  let nextTimerId = 0
  const interaction = createMenuInteraction({
    onOpenChange: (open) => changes.push(open),
    closeDelayMs,
    schedule(callback) {
      const id = ++nextTimerId
      timers.set(id, callback)
      return id
    },
    cancel(id) {
      timers.delete(id)
    },
  })
  return {
    changes,
    timers,
    interaction,
    runTimers() {
      const callbacks = [...timers.values()]
      timers.clear()
      callbacks.forEach((callback) => callback())
    },
  }
}

test('only mouse and hovering pen pointers open hover menus', () => {
  assert.equal(isHoverPointer('mouse'), true)
  assert.equal(isHoverPointer('pen'), true)
  assert.equal(isHoverPointer('touch'), false)

  const { changes, interaction } = createHarness()
  interaction.pointerEnter('touch')
  assert.deepEqual(changes, [])
  interaction.pointerEnter('mouse')
  assert.deepEqual(changes, [true])
})

test('pointer exit is delayed and re-entry cancels dismissal across trigger and content', () => {
  const { changes, timers, interaction, runTimers } = createHarness(160)
  interaction.pointerEnter('mouse')
  interaction.pointerLeave('mouse')
  assert.equal(timers.size, 1)
  interaction.pointerEnter('mouse')
  assert.equal(timers.size, 0)
  runTimers()
  assert.deepEqual(changes, [true, true])

  interaction.pointerLeave('mouse')
  runTimers()
  assert.deepEqual(changes, [true, true, false])
})

test('focused content stays open on pointer exit and closes when focus leaves', () => {
  const { changes, timers, interaction, runTimers } = createHarness()
  interaction.pointerEnter('mouse')
  interaction.pointerLeave('mouse', true)
  assert.equal(timers.size, 0)
  interaction.focusLeave(true)
  assert.deepEqual(changes, [true])
  interaction.focusLeave(false)
  assert.deepEqual(changes, [true, false])
  runTimers()
  assert.deepEqual(changes, [true, false])
})

test('outside interaction dismisses immediately and cancels pending hover close', () => {
  const { changes, timers, interaction, runTimers } = createHarness()
  interaction.pointerEnter('mouse')
  interaction.pointerLeave('mouse')
  interaction.outsidePointerDown()
  assert.equal(timers.size, 0)
  runTimers()
  assert.deepEqual(changes, [true, false])
})
