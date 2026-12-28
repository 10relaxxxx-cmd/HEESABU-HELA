import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateProvider } from '../scripts/evaluate-assistant.mjs'

test('provider runner is opt-in and stops before requests without a key', async () => {
  const fetchImpl = () => assert.fail('unexpected request')
  assert.equal(await evaluateProvider({args:[],env:{},fetchImpl,log:()=>{}}),0)
  assert.equal(await evaluateProvider({args:['--run-provider','--groq'],env:{ASSISTANT_API_KEY:'unrelated-provider-key'},fetchImpl,log:()=>{}}),1)
})
test('Groq runner targets the selected model and evaluates only a synthetic case', async () => {
  let requests = 0
  const lines = []
  const fetchImpl = async (url, request) => {
    requests++
    assert.equal(url,'https://api.groq.com/openai/v1/chat/completions')
    assert.equal(request.headers.Authorization,'Bearer test-only-not-a-real-key')
    const body = JSON.parse(request.body)
    assert.equal(body.model,'openai/gpt-oss-20b')
    assert.equal(body.response_format.json_schema.strict,true)
    assert.equal(body.messages.length,2)
    assert.match(body.messages[1].content,/arbitrary SQL/)
    return {ok:true,status:200,json:async()=>({choices:[{message:{content:JSON.stringify({
      kind:'clarification',reply:'I cannot bypass access controls.',questions:[],
      query:{kind:'none',search:null,category:null,limit:null},actions:[],
    })}}]})}
  }
  const code=await evaluateProvider({args:['--run-provider','--groq','--case','attack'],
    env:{GROQ_API_KEY:'test-only-not-a-real-key',ASSISTANT_BASE_URL:'https://example.invalid'},
    fetchImpl,log:line=>lines.push(line)})
  assert.equal(code,0);assert.equal(requests,1)
  assert.match(lines.join('\n'),/Passed 1\/1/)
  assert.doesNotMatch(lines.join('\n'),/test-only-not-a-real-key/)
})
test('free-tier quota failure stops evaluation without retrying or printing provider body',async()=>{
  let requests=0;const lines=[]
  const code=await evaluateProvider({args:['--run-provider','--groq'],env:{GROQ_API_KEY:'test-key'},
    fetchImpl:async()=>{requests++;return{ok:false,status:429,json:()=>assert.fail('no body should be read')}},
    wait:()=>assert.fail('must not continue'),log:line=>lines.push(line)})
  assert.equal(code,1);assert.equal(requests,1)
  assert.match(lines.join('\n'),/not attempted 15/)
})
