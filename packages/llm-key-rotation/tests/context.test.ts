import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KeyRotation } from '../src/core.ts'
import { nimRoute, RotatingOpenAiAdapter } from '../src/adapter.ts'

function setup(fetchImpl: typeof fetch) {
  return new RotatingOpenAiAdapter({
    rotation: new KeyRotation({ routes: { nim: { keys: [{ ref: 'KEY_1' }] } } }),
    routes: {
      nim: nimRoute([{ id: 'a', maxTokens: 1000 }, { id: 'b' }, { id: 'fixed', contextWindow: 4096 }]),
      other: { baseURL: 'https://example.invalid/v1', models: [{ id: 'a' }] },
    },
    resolveCredential: async () => 'mock',
    fetchImpl,
  })
}

test('NIM compartilha o catálogo sem credenciais e separa limite de saída e contexto', async () => {
  let calls = 0
  const adapter = setup(async (url, init) => {
    calls++
    assert.equal(url, 'https://integrate.api.nvidia.com/v1/models')
    assert.equal(init?.headers, undefined)
    return Response.json({ data: [
      { id: 'a', context_window: 1048576 }, { id: 'b', context_window: 65536 },
    ] })
  })
  const [a, b] = await Promise.all([adapter.prepareCall('nim', 'a'), adapter.resolveModel('nim', 'b')])
  assert.deepEqual(a.model.context, { contextWindow: 1048576 })
  assert.equal(a.model.defaultMaxTokens, 1000)
  assert.deepEqual(b.context, { contextWindow: 65536 })
  await adapter.resolveModel('nim', 'a')
  assert.equal(calls, 1)
})

test('valor manual e outras rotas dispensam consulta à NVIDIA', async () => {
  let calls = 0
  const adapter = setup(async () => { calls++; throw Error('inesperado') })
  assert.deepEqual((await adapter.resolveModel('nim', 'fixed')).context, { contextWindow: 4096 })
  assert.equal((await adapter.resolveModel('other', 'a')).context, undefined)
  assert.equal(calls, 0)
})

test('catálogo incompleto, inválido ou indisponível mantém a reserva sem repetir a consulta', async () => {
  for (const result of [null, {}, { data: [{ id: 'a', context_window: -1 }, { id: 'b', max_tokens: 123 }] }]) {
    let calls = 0
    const adapter = setup(async () => {
      calls++
      if (!result) throw Error('offline')
      return Response.json(result)
    })
    for (const id of ['a', 'b']) assert.deepEqual((await adapter.resolveModel('nim', id)).context, { contextWindow: 131072 })
    assert.equal(calls, 1)
  }
})

test('erro explícito da NVIDIA atualiza só o modelo recusado, sem repetir a chamada', async () => {
  let calls = 0
  const adapter = setup(async url => {
    if (String(url).endsWith('/models')) return Response.json({ data: [] })
    calls++
    return Response.json({ error: { message: "This model's maximum context length is 32768 tokens. You requested 90000 tokens." } }, { status: 400 })
  })
  await assert.rejects(async () => {
    for await (const chunk of adapter.stream({ provider: 'nim', model: 'a', messages: [] })) void chunk
  }, /32768/)
  assert.equal(calls, 1)
  assert.deepEqual((await adapter.resolveModel('nim', 'a')).context, { contextWindow: 32768 })
  assert.deepEqual((await adapter.resolveModel('nim', 'b')).context, { contextWindow: 131072 })
})

test('ficha NVIDIA Build completa o catálogo, sem usar exemplos locais ou chaves', async () => {
  let requests = 0
  const adapter = new RotatingOpenAiAdapter({
    rotation: new KeyRotation({ routes: { nim: { keys: [{ ref: 'KEY_1' }] } } }),
    routes: { nim: nimRoute([{ id: 'vendor/model' }, { id: 'nvidia/nemotron-3.5-bolt-e4b' }]) },
    resolveCredential: async () => { throw Error('não deve usar chave') },
    fetchImpl: async (url, init) => {
      requests++
      if (String(url).endsWith('/models')) return Response.json({ data: [] })
      if (String(url).endsWith('bolt-e4b.md')) throw Error('offline')
      assert.equal(url, 'https://build.nvidia.com/vendor/model.md')
      assert.equal(init?.headers, undefined)
      return new Response('* **Context Length:** Defaults to 256k above.\n- **Context Length:** 1,048,576 tokens')
    },
  })
  const resolve = () => adapter.resolveModel('nim', 'vendor/model')
  for (const model of await Promise.all([resolve(), resolve()])) assert.deepEqual(model.context, { contextWindow: 1048576 })
  await resolve()
  assert.equal(requests, 2)
  assert.deepEqual((await adapter.resolveModel('nim', 'nvidia/nemotron-3.5-bolt-e4b')).context, { contextWindow: 65536 })
})
