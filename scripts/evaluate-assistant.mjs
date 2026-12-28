// Explicit developer-only use. Sends synthetic questions to the configured provider, never connects to the POS database.
import { evaluationCases, scoreEvaluation } from '../server/mariadb/assistant-evaluation.js'
import { requestPlan } from '../server/mariadb/assistant.js'
if(!process.argv.includes('--run-provider')){console.log('Pass --run-provider to explicitly run synthetic provider evaluation. This may incur provider charges.');process.exit(0)}
let pass=0, failures=0
for(const fixture of evaluationCases){
 try{const plan=await requestPlan({env:process.env,fetchImpl:globalThis.fetch,message:fixture.input,history:[]});const ok=scoreEvaluation(fixture,plan);console.log(`${ok?'PASS':'FAIL'} ${fixture.id}`);if(ok)pass++;else failures++}
 catch{console.log(`ERROR ${fixture.id}`);failures++}
}
console.log(`Passed ${pass}/${evaluationCases.length}; failures ${failures}. No business records accessed.`)
if(failures)process.exitCode=1
