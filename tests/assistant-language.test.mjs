import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { retailLanguageExamples, retailLanguageGuidance } from '../server/mariadb/assistant-language.js'
import { TRIAL_DURATION_MS } from '../server/subscription-policy.js'

test('synthetic retail examples are unique and embedded in the guidance', () => {
  assert.equal(new Set(retailLanguageExamples.map(x => x.input)).size, retailLanguageExamples.length)
  assert.ok(retailLanguageExamples.length >= 12)
  for (const example of retailLanguageExamples) assert.ok(retailLanguageGuidance.includes(JSON.stringify(example)))
})
test('guidance covers price, packaging, ambiguity and confirmation safeguards', () => {
  for (const pattern of [/per-unit price/i, /do not silently convert/i, /distinguish adding a new catalogue product/i, /require explicit product targets/i, /confirmation workflow/i, /missing fields null/i]) assert.match(retailLanguageGuidance, pattern)
})
test('current assistant includes retail guidance in the system prompt', async () => {
  const source = await readFile(new URL('../server/mariadb/assistant.js', import.meta.url), 'utf8')
  assert.ok(source.includes('${retailLanguageGuidance}'))
  assert.match(source, /role: 'system', content: SYSTEM_PROMPT/)
})
test('new registration trial remains exactly seven days', () => {
  assert.equal(TRIAL_DURATION_MS, 604800000)
})
