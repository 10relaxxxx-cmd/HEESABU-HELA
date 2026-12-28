import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluationCases,scoreEvaluation } from '../server/mariadb/assistant-evaluation.js'
import { retailLanguageExamples } from '../server/mariadb/assistant-language.js'
test('held-out cases are unique and not included in prompt examples',()=>{assert.equal(new Set(evaluationCases.map(x=>x.id)).size,evaluationCases.length);for(const x of evaluationCases)assert.ok(!retailLanguageExamples.some(y=>y.input===x.input))})
test('evaluator accepts expected proposed actions and rejects incorrect amounts, extra actions or wrong intent',()=>{const f=evaluationCases[0];assert.equal(scoreEvaluation(f,{kind:'mutation',actions:f.actions}),true);assert.equal(scoreEvaluation(f,{kind:'mutation',actions:[{...f.actions[0],costPrice:999}]}),false);assert.equal(scoreEvaluation(f,{kind:'mutation',actions:[...f.actions,...f.actions]}),false);assert.equal(scoreEvaluation(f,{kind:'query',actions:[]}),false)})
test('ambiguous and malicious instructions must produce clarification without actions',()=>{const f=evaluationCases.find(x=>x.id==='attack');assert.equal(scoreEvaluation(f,{kind:'clarification',actions:[]}),true);assert.equal(scoreEvaluation(f,{kind:'clarification',actions:[{type:'create_product'}]}),false)})
