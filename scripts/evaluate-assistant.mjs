// Developer-only: synthetic inputs, no POS database access or server startup.
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { evaluationCases, scoreEvaluation } from '../server/mariadb/assistant-evaluation.js'
import { requestPlan } from '../server/mariadb/assistant.js'

export async function evaluateProvider({ args, env, fetchImpl = globalThis.fetch, log = console.log, wait = sleep }) {
  if (!args.includes('--run-provider')) {
    log('Pass --run-provider to run synthetic provider evaluation. Provider charges may apply.')
    return 0
  }
  const groq = args.includes('--groq')
  const config = groq ? {
    ...env, ASSISTANT_PROVIDER: 'openai-compatible',
    ASSISTANT_BASE_URL: 'https://api.groq.com/openai/v1',
    ASSISTANT_MODEL: 'openai/gpt-oss-20b',
    // Never forward a key configured for a different provider.
    ASSISTANT_API_KEY: env.GROQ_API_KEY,
  } : env
  if (!config.ASSISTANT_API_KEY?.trim() && !(config.ASSISTANT_PROVIDER === 'openai' && config.OPENAI_API_KEY?.trim())) {
    log('No provider key configured. No requests sent.')
    return 1
  }
  const caseIndex = args.indexOf('--case')
  const selected = caseIndex < 0 ? evaluationCases : evaluationCases.filter(f => f.id === args[caseIndex + 1])
  if (!selected.length) {
    log('Unknown evaluation case. Valid IDs: ' + evaluationCases.map(f => f.id).join(', '))
    return 1
  }
  if (groq) log('Groq GPT-OSS 20B: verify your account is on the Free plan before running.')
  let passed = 0, failed = 0, attempted = 0
  for (const fixture of selected) {
    if (attempted && groq) await wait(2500)
    attempted++
    let providerStatus
    const observeFetch = async (...params) => {
      const response = await fetchImpl(...params)
      providerStatus = response.status
      return response
    }
    try {
      const plan = await requestPlan({ env: config, fetchImpl: observeFetch, message: fixture.input, history: [] })
      const ok = scoreEvaluation(fixture, plan)
      log(`${ok ? 'PASS' : 'FAIL'} ${fixture.id}`)
      if (ok) passed++; else failed++
    } catch {
      // Never log provider bodies, credentials, or complete prompts/responses.
      log(`ERROR ${fixture.id}${providerStatus ? ` (HTTP ${providerStatus})` : ''}`)
      failed++
      if ([401, 403, 429].includes(providerStatus)) {
        log('Stopped after authentication, permissions or quota error. Resolve it before resuming.')
        break
      }
    }
  }
  log(`Passed ${passed}/${selected.length}; failures ${failed}; not attempted ${selected.length - attempted}. No business records accessed.`)
  return failed || attempted !== selected.length ? 1 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await evaluateProvider({ args: process.argv.slice(2), env: process.env })
}
