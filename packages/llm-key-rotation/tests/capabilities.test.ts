import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { KeyRotation } from '../src/core.ts'
import { RotatingOpenAiAdapter, nimRoute, toWireBody, toWireMessages } from '../src/adapter.ts'
import type { AdapterDeps, BlockLike, GenerateOptionsLike } from '../src/adapter.ts'
import { capabilities, describe } from '../src/capabilities.ts'

const qwen = 'qwen/qwen4-35b-a3b'
const llama = 'meta/llama-3.3-70b-instruct'
const tool = { name: 'ping', description: 'ping', parameters: { type: 'object' } }
const image = { type: 'image', attachment: { attachmentId: 'A', mediaType: 'image/png', width: 60, height: 40, bytes: 500 } }
function fixture(overrides: Partial<AdapterDeps> = {}) {
  return new RotatingOpenAiAdapter({
    rotation: new KeyRotation({ routes: { nim: { keys: [{ ref: 'A1' }, { ref: 'A2' }] } } }),
    routes: { nim: nimRoute([qwen, llama].map(id => ({ id, contextWindow: 1000 }))) },
    resolveCredential: async ref => ref,
    fetchImpl: async () => { throw Error('rede inesperada') },
    ...overrides,
  })
}
function wire(model: string, reasoningEffort = 'medium') {
  return toWireBody({ model, provider: 'nim', reasoningEffort, messages: [], tools: [tool] }, nimRoute([{ id: model }]))
}

test('perfis de todo o bundle têm esforço padrão válido e não misturam parâmetros', () => {
  const yaml = readFileSync(new URL('../../../cordis.patch.yml', import.meta.url), 'utf8')
  const ids = [...yaml.matchAll(/\{ id: ([^ ,}]+\/[^ ,}]+)/g)].map(m => m[1])
  assert.equal(ids.length, 16)
  assert.equal(ids.filter(id => capabilities(true, id).vision).length, 9)
  for (const id of ids) {
    const cap = capabilities(true, id)
    if (cap.defaultEffort) assert.ok(cap.levels?.includes(cap.defaultEffort))
    for (const effort of cap.levels ?? ['medium']) {
      const data = wire(id, effort)
      assert.ok(!(data.reasoning_effort && data.chat_template_kwargs), id)
      assert.equal(Boolean(data.tools), cap.tools)
    }
  }
})

test('Qwen anuncia visão no seletor e na resolução, preserva medium como On e só envia o interruptor', async () => {
  const adapter = fixture()
  const [a, b] = await adapter.listModels('nim')
  assert.deepEqual(a.inputModalities, ['text', 'image'])
  assert.deepEqual(b.inputModalities, ['text'])
  const { model } = await adapter.prepareCall('nim', qwen)
  assert.deepEqual(model.inputModalities, a.inputModalities)
  assert.deepEqual(model.reasoning, { efforts: [{ id: 'off', name: 'Off' }, { id: 'medium', name: 'On' }], defaultEffort: 'medium' })
  for (const effort of ['medium', 'high', 'low', 'off']) {
    assert.equal(wire(qwen, effort).reasoning_effort, undefined)
    assert.deepEqual(wire(qwen, effort).chat_template_kwargs, { enable_thinking: effort !== 'off' })
  }
})

test('esforços nativos, modelos fixos e modelos sem ferramentas', () => {
  assert.equal(wire('thinkingmachines/inkling-2-mini', 'off').reasoning_effort, 'none')
  assert.equal(wire('thinkingmachines/inkling-2-small', 'xhigh').reasoning_effort, 'xhigh')
  assert.equal(wire('nvidia/nemotron-3.5-super-vl-120b-a12b', 'medium').reasoning_effort, undefined)
  assert.deepEqual(wire('minimaxai/minimax-m3.1-flash', 'high').chat_template_kwargs, { reasoning_effort: 'high' })
  assert.equal(wire('stepfun-ai/step-5-preview', 'off').chat_template_kwargs, undefined)
  assert.equal(wire('nvidia/riva-translate-4b-instruct-v2').tools, undefined)
  assert.equal(wire('nvidia/nemotron-3.5-decision-8b').tools, undefined)
  assert.equal(describe(capabilities(true, llama)).reasoning, undefined)
})

async function consume(adapter: RotatingOpenAiAdapter, model: string, content: BlockLike[]) {
  const options: GenerateOptionsLike = { provider: 'nim', model, messages: [{ role: 'user', content }] }
  for await (const chunk of adapter.stream(options)) void chunk
}

test('imagens em ordem, uma leitura por anexo e o mesmo corpo após 429', async () => {
  let reads = 0
  const bodies: string[] = []
  const adapter = fixture({
    resolveAttachments: () => ({
      async readImageRequest(ref, target) {
        assert.equal(ref.attachmentId, 'A')
        assert.equal(target.width, 60)
        reads++
        return { mediaType: 'image/jpeg', data: Buffer.from('abc') }
      },
    }),
    fetchImpl: async (_, init) => {
      bodies.push(String(init?.body))
      if (bodies.length === 1) return new Response('rate limited', { status: 429 })
      return new Response('data: [DONE]\n\n')
    },
  })
  await consume(adapter, qwen, [{ type: 'text', text: 'antes' }, image, { type: 'text', text: 'depois' }, { ...image }])
  assert.equal(reads, 1)
  assert.equal(bodies.length, 2)
  assert.equal(bodies[0], bodies[1])
  const part = { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,YWJj' } }
  assert.deepEqual(JSON.parse(bodies[0]).messages[0].content, [
    { type: 'text', text: 'antes' }, part, { type: 'text', text: 'depois' }, part,
  ])
})

test('não envia bytes omitidos pelo Harness e recusa imagens sem serviço ou sem visão antes de chamar a API', async () => {
  const adapter = fixture()
  await assert.rejects(consume(adapter, qwen, [image]), /Serviço de imagens/)
  await assert.rejects(consume(adapter, llama, [image]), /não aceita imagens/)
  const wire = toWireMessages({ model: qwen, provider: 'nim', messages: [{ role: 'user', content: [{ ...image, offloaded: true }] }] })
  assert.match(JSON.stringify(wire), /omitida/)
  assert.doesNotMatch(JSON.stringify(wire), /image_url/)
})

test('imagens de resultados ficam depois de todos os retornos paralelos', () => {
  const wire = toWireMessages({ model: qwen, provider: 'nim', messages: [
    { role: 'tool', toolCallId: '1', content: [image] },
    { role: 'tool', toolCallId: '2', content: [{ type: 'text', text: 'fim' }] },
  ] }, new Map([[image, 'data:image/png;base64,YWJj']]))
  assert.deepEqual(wire.map(m => m.role), ['tool', 'tool', 'user'])
})

test('erro 400 dentro de SSE HTTP 200 é uma requisição inválida e não troca de chave', async () => {
  let calls = 0
  const adapter = fixture({ fetchImpl: async () => {
    calls++
    return new Response('data: {"error":{"message":"Invalid request","type":"invalid_request_error","code":400}}\n\n')
  } })
  await assert.rejects(consume(adapter, qwen, [{ type: 'text', text: 'teste' }]), { code: 'INVALID_REQUEST', status: 400 })
  assert.equal(calls, 1)
})
const screening = () => new Response(JSON.stringify({ error: { message: 'input rejected by content safety screening' } }), { status: 422 })
const done = () => new Response('data: [DONE]\n\n')
const resolveAttachments = () => ({
  async readImageRequest() { return { mediaType: 'image/jpeg', data: Buffer.from('abc') } },
})

test('422 NIM preserva os retornos paralelos, a chave e o histórico, sem reenviar a captura no turno seguinte', async () => {
  const rotation = new KeyRotation({ routes: { nim: { keys: [{ ref: 'A1' }, { ref: 'A2' }] } } })
  const requests: string[] = []
  const adapter = fixture({
    rotation, resolveAttachments,
    fetchImpl: async (_, init) => {
      requests.push(String(init?.body))
      if (requests.length <= 2) assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer A1')
      return requests.length === 1 ? screening() : done()
    },
  })
  const input = { provider: 'nim', model: qwen, sessionId: 'X', messages: [
    { role: 'assistant', content: ['1', '2'].map(id => ({ type: 'tool-call', id, name: 'ping', arguments: '{}' })) },
    { role: 'tool', toolCallId: '1', content: [image] },
    { role: 'tool', toolCallId: '2', content: [{ type: 'text', text: 'resultado' }] },
  ] }
  const initial = structuredClone(input)
  for await (const c of adapter.stream(input)) void c
  assert.deepEqual(input, initial)
  assert.equal(rotation.meter('nim')?.calls, 2)
  assert.match(requests[0], /image_url/)
  assert.doesNotMatch(requests[1], /image_url|base64/)
  assert.match(requests[1], /Imagem indisponível/)
  assert.deepEqual(JSON.parse(requests[1]).messages.slice(1).map((m: { tool_call_id: string }) => m.tool_call_id), ['1', '2'])
  const next = { ...initial, messages: [...initial.messages, { role: 'user', content: [{ type: 'text', text: 'continue' }] }] }
  for await (const c of adapter.stream(next)) void c
  assert.doesNotMatch(requests[2], /image_url/)
  for await (const c of adapter.stream({ ...next, sessionId: 'Y' })) void c
  assert.match(requests[3], /image_url/)
  for await (const c of adapter.stream({ ...next, messages: [...next.messages, { role: 'user', content: [image] }] })) void c
  assert.match(requests[4], /image_url/)
})

test('422 não cria loop nem altera outros erros, não memoriza falhas e respeita o limite da conta', async () => {
  let calls = 0
  const adapter = fixture({ resolveAttachments, fetchImpl: async () => { calls++; return screening() } })
  await assert.rejects(consume(adapter, qwen, [image]), /sem imagens/)
  assert.equal(calls, 2)
  await assert.rejects(consume(adapter, qwen, [image]), /sem imagens/)
  assert.equal(calls, 4)
  await assert.rejects(consume(adapter, qwen, [{ type: 'text', text: 'oi' }]), /sem imagens/)
  assert.equal(calls, 5)
  const other = fixture({ resolveAttachments, fetchImpl: async () => { calls++; return new Response('formato', { status: 422 }) } })
  await assert.rejects(consume(other, qwen, [image]), /formato/)
  assert.equal(calls, 6)
  const limited = fixture({ rotation: new KeyRotation({ routes: { nim: { keys: [{ ref: 'a', daily: 1 }] } } }),
    resolveAttachments, fetchImpl: async () => { calls++; return screening() } })
  await assert.rejects(consume(limited, qwen, [image]), /Sem vaga/)
  assert.equal(calls, 7)
})
