import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RotatingOpenAiAdapter, nimRoute } from '../src/adapter.ts'
import type { GenerateOptionsLike } from '../src/adapter.ts'
import { KeyRotation } from '../src/core.ts'

import type { VisionEvent } from '../src/diagnostics.ts'
const inkling = 'thinkingmachines/inkling-2-mini'
const main = 'meta/llama-3.3-70b-instruct'
const superVL = 'nvidia/nemotron-3.5-super-vl-120b-a12b'
const kimi = 'moonshotai/kimi-k3.1-pro'
const image = { type: 'image', attachment: { attachmentId: 'a', width: 123, height: 456, bytes: 3, mediaType: 'image/png' } }
const options: GenerateOptionsLike = {
  provider: 'nim', model: main, system: 'privado', tools: [{ name: 'captura', description: 'privado', parameters: {} }],
  messages: [
    { role: 'user', content: [{type: 'text', text: 'pedido privado'}] },
    { role: 'assistant', content: [{type: 'tool-call', id: '1', name: 'captura', arguments: '{}'}] },
    { role: 'tool', toolCallId: '1', content: [{type:'text', text:'captura salva'}, image] },
  ],
}
function answer(content: string) {
  return new Response('data: ' + JSON.stringify({choices:[{delta:{content}, finish_reason:'stop'}],usage:{total_tokens:7}}) + '\n\ndata: [DONE]\n\n')
}
function fixture(visual: (model: string) => Response, allowTextFallback = true) {
  const requests: any[] = []
  const events: VisionEvent[] = []
  const rotation = new KeyRotation({routes:{nim:{keys:[{ref:'KEY_A'},{ref:'KEY_B'}]}}})
  const route = nimRoute([main,superVL,kimi,inkling].map(id=>({id,contextWindow:8192})))
  route.vision = { models: [superVL, kimi], allowTextFallback }
  const adapter = new RotatingOpenAiAdapter({
    onVisionEvent: event => events.push(event), rotation, routes: { nim:route }, resolveCredential: async ref => ref,
    resolveAttachments: () => ({async readImageRequest(ref) {
      return {mediaType:'image/png',data:Buffer.from(ref.attachmentId === 'different' ? 'xyz' : 'abc')}
    }}),
    fetchImpl: async (_, init) => {
      const body = JSON.parse(String(init?.body))
      requests.push(body)
      return body.model === main ? answer('final') : visual(body.model)
    },
  })
  async function run(input = options) {
    let text = ''
    for await (const chunk of adapter.stream(input)) if (chunk.type === 'text-delta') text += chunk.text
    return text
  }
  return {run,requests,rotation,adapter,events,route}
}

test('visão isolada, resultado de ferramenta preservado, cache por bytes e medidor', async () => {
  const {run,requests,adapter,rotation} = fixture(() => answer('Botão azul à esquerda'))
  assert.deepEqual((await adapter.resolveModel('nim',main)).inputModalities,['text','image'])
  assert.deepEqual((await adapter.listModels('nim'))[0].inputModalities,['text','image'])
  const original = structuredClone(options)
  assert.equal(await run(), 'final')
  assert.deepEqual(options,original)
  assert.deepEqual(requests.map(r=>r.model),[superVL,main])
  assert.equal(requests[0].messages.length,1)
  assert.match(JSON.stringify(requests[0]), /image_url/)
  assert.doesNotMatch(JSON.stringify(requests[0]), /privado|captura salva|tools/)
  assert.doesNotMatch(JSON.stringify(requests[1]), /base64|image_url/)
  assert.equal(requests[1].messages.at(-1).tool_call_id,'1')
  assert.match(requests[1].messages.at(-1).content,/captura salva.*\n.*\nBotão azul/)
  assert.equal(requests[1].tools.length,1)
  assert.equal(rotation.meter('nim')?.tokens,14)
  const withId = (attachmentId: string) => ({...image,attachment:{...image.attachment,attachmentId}})
  await run({...options,messages:[{role:'user',content:[withId('b'),withId('different'),withId('different')]}]})
  assert.deepEqual(requests.map(r=>r.model),[superVL,main,superVL,main])
  assert.match(JSON.stringify(requests[2]),/eHl6/)
  assert.equal((requests[3].messages.at(-1).content.match(/Botão azul/g) ?? []).length,3)
})

test('503 temporário tenta segundo modelo e preserva conversa', async () => {
  const {run,requests} = fixture(model => model===superVL ?
    new Response('content safety screening is temporarily unavailable',{status:503}) : answer('Mapa'))
  await run()
  assert.deepEqual(requests.map(r=>r.model),[superVL,kimi,main])
  assert.match(requests[2].messages.at(-1).content,/Mapa/)
})

test('503 com Retry-After longo pausa visão e informa indisponibilidade sem inventar descrição', async () => {
  const unavailable = () => new Response('content safety screening is temporarily unavailable',{status:503,headers:{'retry-after':'60'}})
  const {run,requests} = fixture(unavailable)
  await run()
  await run()
  assert.deepEqual(requests.map(r=>r.model),[superVL,main,main])
  assert.match(requests[1].messages.at(-1).content,/temporariamente indisponível/)
  const strict = fixture(unavailable,false)
  await assert.rejects(strict.run(),/503/)
  assert.equal(strict.requests.length,1)
})

test('422 de triagem não repassa imagem a outro modelo, nem envia bytes ao principal', async () => {
  const {run,requests} = fixture(()=>new Response('input rejected by content safety screening',{status:422}))
  await run()
  assert.deepEqual(requests.map(r=>r.model),[superVL,main])
  assert.match(requests[1].messages.at(-1).content,/422/)
  await run()
  assert.deepEqual(requests.map(r=>r.model),[superVL,main,main])
  assert.doesNotMatch(JSON.stringify(requests[1]),/image_url/)
})

test('sem imagens ou com anexos omitidos não dispara leitura e não altera a rota textual',async()=>{
  const {run,requests} = fixture(()=>{throw Error('inesperado')})
  await run({...options,messages:[options.messages[0]]})
  await run({...options,messages:[{role:'user',content:[{...image,offloaded:true}]}]})
  assert.deepEqual(requests.map(r=>r.model),[main,main])
  assert.doesNotMatch(JSON.stringify(requests),/image_url/)
})

test('429 usa rotação na própria leitura, sem repetir o agente', async () => {
  let count = 0
  const {run,requests,rotation} = fixture(() => ++count === 1
    ? new Response('rate limited', {status:429}) : answer('Lido'))
  assert.equal(await run(),'final')
  assert.deepEqual(requests.map(r=>r.model),[superVL,superVL,main])
  assert.equal(rotation.meter('nim')?.calls,3)
  assert.equal(rotation.meter('nim')?.keys[0].fails,1)
})

test('cancelamento durante a espera não dispara segundo modelo nem conversa', async () => {
  const controller = new AbortController()
  const {run,requests} = fixture(() => {
    setTimeout(()=>controller.abort(),20)
    return new Response('indisponível',{status:503})
  })
  await assert.rejects(run({...options,signal:controller.signal}),{ name:'AbortError' })
  assert.equal(requests.length,1)
})

test('mesmo modelo visual como principal não entra em recursão',async()=>{
  const {run,requests} = fixture(()=>answer('texto'))
  await run({...options,model:superVL})
  assert.deepEqual(requests.map(r=>r.model),[superVL])
  assert.match(JSON.stringify(requests[0]),/image_url/)
  assert.equal(requests[0].tools.length,1)
})

const native = { ...options, model: inkling }
const down = () => new Response('content safety screening is temporarily unavailable. privado', {status:503})

test('Inkling 2 Mini recebe o anexo original e não usa leitor auxiliar', async () => {
  const {run,requests,events,adapter} = fixture(()=>answer('vi'))
  assert.match(String((await adapter.resolveModel('nim',inkling)).description),/Visão nativa/)
  assert.equal(await run({...native,messages:[{role:'user',content:[image]}]}),'vi')
  assert.equal(requests.length,1)
  assert.equal(requests[0].model,inkling)
  assert.match(JSON.stringify(requests[0]),/image_url/)
  assert.deepEqual(events.map(e=>e.etapa),['nativa'])
  assert.equal(events[0].modelo,inkling)
})

test('503 nativo isola leitura, reutiliza cache e envia só descrição ao principal',async()=>{
  let i=0
  const {run,requests,events} = fixture(m=>m===superVL ? answer('leitura') : ++i%2 ? down() : answer('final'))
  assert.equal(await run(native),'final')
  assert.deepEqual(requests.map(r=>r.model),[inkling,superVL,inkling])
  assert.match(JSON.stringify(requests[0]),/image_url/)
  assert.doesNotMatch(JSON.stringify(requests[1]),/privado|tools/)
  assert.doesNotMatch(JSON.stringify(requests[2]),/image_url/)
  assert.match(JSON.stringify(requests[2]),/leitura/)
  assert.deepEqual(events.map(e=>e.etapa),['nativa','auxiliar','texto'])
  assert.equal(events[0].http,503)
  assert.equal(events[0].resultado,'triagem indisponível')
  assert.ok(events.every(e=>e.id===events[0].id && e.ms>=0))
  assert.doesNotMatch(JSON.stringify(events),/privado|leitura|base64|KEY_A|YWJj/)
  await run(native)
  assert.equal(events[4].etapa,'cache')
  assert.equal(events[4].modelo,superVL)
})

test('422 nativo não encaminha a outro modelo e respeita modo estrito',async()=>{
  const reject = ()=>new Response('input rejected by content safety screening',{status:422})
  let calls=0
  const {run,requests,events} = fixture(()=>++calls===1?reject():answer('texto'))
  await run(native)
  assert.deepEqual(requests.map(r=>r.model),[inkling,inkling])
  assert.doesNotMatch(JSON.stringify(requests[1]),/image_url/)
  assert.deepEqual(events.map(e=>e.etapa),['nativa','texto'])
  assert.equal(events[0].http,422)
  const strict=fixture(reject,false)
  await assert.rejects(strict.run(native),/screening/)
  assert.equal(strict.requests.length,1)
})

test('503 depois de um delta não duplica a resposta',async()=>{
  const {run,requests}=fixture(()=>new Response('data: {"choices":[{"delta":{"content":"parcial"}}]}\n\ndata: {"error":{"code":503,"message":"indisponível"}}\n\n'))
  await assert.rejects(run(native),/indisponível/)
  assert.equal(requests.length,1)
})

test('503 com Retry-After longo suspende os leitores e distingue continuação textual',async()=>{
  let calls=0
  const {run,events,requests}=fixture(()=>++calls===1?new Response('unavailable',{status:503,headers:{'retry-after':'60'}}):answer('texto'))
  await run(native)
  assert.deepEqual(requests.map(r=>r.model),[inkling,inkling])
  assert.deepEqual(events.map(e=>e.etapa),['nativa','espera','texto'])
  assert.match(events[2].resultado,/0\/1/)
})

test('diagnóstico pode ser desativado',async()=>{
  const {run,events,route}=fixture(()=>answer('ok'))
  route.vision!.diagnostics=false
  await run(native)
  assert.equal(events.length,0)
})

test('arquivo de diagnósticos contém metadados e mantém apenas uma cópia anterior', async () => {
  const { writeVisionEvent } = await import('../src/diagnostics.ts')
  const { mkdtempSync, readFileSync, rmSync, writeFileSync } = await import('node:fs')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dir = mkdtempSync(join(tmpdir(), 'martelo-vision-'))
  try {
    const path = join(dir,'visao.log')
    const event: VisionEvent = { id:'1234', etapa:'nativa', modelo:inkling, ms:18, resultado:'erro HTTP', http:503 }
    writeVisionEvent(event,dir)
    const {data,...saved}=JSON.parse(readFileSync(path,'utf8'))
    assert.ok(Date.parse(data))
    assert.deepEqual(saved,event)
    for(const char of ['a','b']){
      writeFileSync(path,char.repeat(512*1024))
      writeVisionEvent(event,dir)
      assert.equal(readFileSync(path+'.1','utf8')[0],char)
      assert.equal(JSON.parse(readFileSync(path,'utf8')).modelo,inkling)
    }
  } finally { rmSync(dir,{recursive:true,force:true}) }
})
