import { test } from 'node:test'
import assert from 'node:assert/strict'
import { RotatingOpenAiAdapter, nimRoute } from '../src/adapter.ts'
import type { GenerateOptionsLike } from '../src/adapter.ts'
import { KeyRotation } from '../src/core.ts'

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
  const rotation = new KeyRotation({routes:{nim:{keys:[{ref:'KEY_A'},{ref:'KEY_B'}]}}})
  const route = nimRoute([main,superVL,kimi].map(id=>({id,contextWindow:8192})))
  route.vision = { models: [superVL, kimi], allowTextFallback }
  const adapter = new RotatingOpenAiAdapter({
    rotation, routes: { nim:route }, resolveCredential: async ref => ref,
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
  return {run,requests,rotation,adapter}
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
  assert.deepEqual(requests.map(r=>r.model),[superVL,superVL])
  assert.match(JSON.stringify(requests[0]),/image_url/)
  assert.doesNotMatch(JSON.stringify(requests[1]),/image_url/)
})
