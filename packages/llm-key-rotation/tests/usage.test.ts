import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cacheEvent, normalizeUsage } from '../src/usage.ts'
import type { CacheEvent } from '../src/usage.ts'
import { RotatingOpenAiAdapter, nimRoute, parseSseStream } from '../src/adapter.ts'
import { KeyRotation } from '../src/core.ts'

const sample = { prompt_tokens:1000, completion_tokens:25, prompt_tokens_details:{cached_tokens:800} }
const response = (usage: unknown) => new Response('data: ' + JSON.stringify({usage}) + '\n\ndata: [DONE]\n\n')

test('SSE NIM separa 800 acertos sem duplicar os 1000 tokens de entrada', async () => {
  const chunks = []
  for await(const chunk of parseSseStream(response({...sample,total_tokens:1025}).body!)) chunks.push(chunk)
  assert.deepEqual(chunks[0],{type:'usage',usage:{inputTokens:200,outputTokens:25,totalTokens:1025,cacheReadTokens:800}})
  assert.ok(chunks[0].type === 'usage')
  assert.equal(cacheEvent('test',false,chunks[0].usage).acertosPercentual,80)
})

test('leitura, gravação e raciocínio não aumentam o total',()=>{
  const result = normalizeUsage({...sample,cache_creation_input_tokens:50,completion_tokens_details:{reasoning_tokens:10}})
  assert.deepEqual(result,{inputTokens:150,cacheReadTokens:800,cacheWriteTokens:50,reasoningTokens:10,outputTokens:25,totalTokens:1025})
  assert.deepEqual(cacheEvent('m',true,result),{modelo:'m',etapa:'auxiliar',entrada:1000,leitura:800,gravacao:50,acertosPercentual:80})
})

test('zero informado é diferente de métrica ausente ou impossível',()=>{
  for (const value of [undefined,-1,0.5,1001,NaN]) {
    const result=normalizeUsage({...sample,prompt_tokens_details:{cached_tokens:value}})
    assert.equal(result.inputTokens,1000)
    assert.equal(result.cacheReadTokens,undefined)
    assert.equal(cacheEvent('m',false,result).acertosPercentual,null)
  }
  const zero=normalizeUsage({...sample,prompt_tokens_details:{cached_tokens:0}})
  assert.equal(cacheEvent('m',false,zero).acertosPercentual,0)
  assert.equal(cacheEvent('m',false).entrada,null)
})

test('campos alternativos não somam a mesma leitura duas vezes',()=>{
  const expected={inputTokens:200,outputTokens:25,totalTokens:1025,cacheReadTokens:800}
  assert.deepEqual(normalizeUsage({...sample,prompt_cache_hit_tokens:800}),expected)
  assert.deepEqual(normalizeUsage({prompt_cache_hit_tokens:800,prompt_cache_miss_tokens:200,completion_tokens:25}),expected)
  assert.deepEqual(normalizeUsage({input_tokens:200,cache_read_input_tokens:800,output_tokens:25}),expected)
})

test('o medidor mantém o total, o diagnóstico distingue modelos e pode ser desligado',async()=>{
  const events: CacheEvent[]=[]
  const rotation=new KeyRotation({routes:{nim:{keys:[{ref:'KEY1'},{ref:'KEY2'}]}}})
  const route=nimRoute([{id:'m'},{id:'outro'}])
  const adapter=new RotatingOpenAiAdapter({
    rotation, routes:{nim:route},resolveCredential:async ref=>ref,
    fetchImpl:async()=>response(sample),onCacheEvent:e=>events.push(e),
  })
  const run=async(model:string)=>{
    for await (const chunk of adapter.stream({provider:'nim',model,messages:[]})) void chunk
  }
  await run('m')
  await run('outro')
  route.cacheDiagnostics=false
  await run('m')
  assert.deepEqual(events.map(e=>e.modelo),['m','outro'])
  assert.equal(rotation.meter('nim')?.tokens,3075)
  assert.equal(rotation.meter('nim')?.calls,3)
  assert.doesNotMatch(JSON.stringify(events),/KEY/)
})
