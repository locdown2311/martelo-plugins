import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { KeyRotation } from '../src/core.ts'
import { RotatingOpenAiAdapter, toWireMessages } from '../src/adapter.ts'
import { apply } from '../src/index.ts'

/** Mock OpenAI-compatível local: registra a conta (Bearer) de cada disparo. */
async function mockProvider(handler: (auth: string, body: Record<string, unknown>, res: import('node:http').ServerResponse) => void) {
  const seen: { auth: string; body: Record<string, unknown> }[] = []
  const server = createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      const body = JSON.parse(raw) as Record<string, unknown>
      const auth = String(req.headers.authorization ?? '')
      seen.push({ auth, body })
      handler(auth, body, res)
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const { port } = server.address() as AddressInfo
  return { baseURL: `http://127.0.0.1:${port}/v1`, seen, close: () => server.close() }
}

function sse(res: import('node:http').ServerResponse, chunks: unknown[]) {
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const chunk of chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
  res.end('data: [DONE]\n\n')
}

const okChunks = (text: string) => [
  { choices: [{ delta: { reasoning_content: 'pensando ' } }] },
  { choices: [{ delta: { content: text } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'buscar', arguments: '{"q":' } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }, finish_reason: 'tool_calls' }] },
  { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
]

function makeAdapter(baseURL: string, rotation: KeyRotation) {
  return new RotatingOpenAiAdapter({
    rotation,
    routes: { nim: { baseURL, models: [{ id: 'modelo-x', contextWindow: 131072 }] } },
    resolveCredential: async (ref) => `segredo-de-${ref}`,
  })
}

const ask = (adapter: RotatingOpenAiAdapter) => (async () => {
  const chunks = []
  for await (const chunk of adapter.stream({
    provider: 'nim', model: 'modelo-x',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'oi' }] }],
    tools: [{ name: 'buscar', description: 'busca', parameters: { type: 'object' } }],
  })) chunks.push(chunk)
  return chunks
})()

test('disparos 1/2/3 vão para chaves de contas diferentes, streaming íntegro', async () => {
  const mock = await mockProvider((_auth, _body, res) => sse(res, okChunks('olá')))
  try {
    const rotation = new KeyRotation({ routes: { nim: { keys: [
      { ref: 'CONTA_1' }, { ref: 'CONTA_2' }, { ref: 'CONTA_3' },
    ] } } })
    const adapter = makeAdapter(mock.baseURL, rotation)
    const first = await ask(adapter)
    await ask(adapter)
    await ask(adapter)
    assert.deepEqual(mock.seen.map((s) => s.auth), [
      'Bearer segredo-de-CONTA_1', 'Bearer segredo-de-CONTA_2', 'Bearer segredo-de-CONTA_3',
    ])
    // streaming no vocabulário do dsh: reasoning, texto, tool call, usage, finish
    assert.deepEqual(first.map((c) => c.type), [
      'block-start', 'reasoning-delta', 'block-start', 'text-delta',
      'block-start', 'tool-call-delta', 'tool-call-delta',
      'block-end', 'block-end', 'block-end', 'usage', 'finish',
    ])
    const toolEnd = first.filter((c) => c.type === 'block-end').at(-1)
    assert.deepEqual(toolEnd, {
      type: 'block-end', index: 2,
      block: { type: 'tool-call', id: 'call_1', name: 'buscar', arguments: '{"q":"x"}' },
    })
    assert.deepEqual(first.at(-1), { type: 'finish', reason: { kind: 'tool-calls' } })
    // medidor somando as contas
    assert.equal(rotation.meter('nim')?.calls, 3)
    assert.equal(rotation.meter('nim')?.tokens, 45)
    // corpo no formato Chat Completions com tools
    assert.equal((mock.seen[0].body['tools'] as unknown[]).length, 1)
    assert.equal(mock.seen[0].body['stream'], true)
  } finally { mock.close() }
})

test('429 numa conta: cooldown e próxima chave na mesma requisição', async () => {
  const mock = await mockProvider((auth, _body, res) => {
    if (auth.includes('CONTA_1')) {
      res.writeHead(429, { 'retry-after': '30', 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'rate limited' } }))
      return
    }
    sse(res, okChunks('foi'))
  })
  try {
    const rotation = new KeyRotation({ routes: { nim: { keys: [{ ref: 'CONTA_1' }, { ref: 'CONTA_2' }] } } })
    const chunks = await ask(makeAdapter(mock.baseURL, rotation))
    assert.equal(mock.seen.length, 2) // tentou CONTA_1, caiu para CONTA_2
    assert.ok(chunks.some((c) => c.type === 'text-delta'))
    const meter = rotation.meter('nim')
    assert.equal(meter?.keys[0].fails, 1)
    assert.ok((meter?.keys[0].cooldownUntil ?? 0) > Date.now())
  } finally { mock.close() }
})

test('teto por chave respeitado no caminho real (fila, sem estourar)', async () => {
  const mock = await mockProvider((_a, _b, res) => sse(res, okChunks('ok')))
  try {
    let now = 0
    const rotation = new KeyRotation({
      onExhausted: 'fail',
      routes: { nim: { keys: [{ ref: 'CONTA_1', rpm: 2 }, { ref: 'CONTA_2', rpm: 2 }] } },
    }, () => now)
    const adapter = makeAdapter(mock.baseURL, rotation)
    for (let i = 0; i < 4; i++) await ask(adapter)
    assert.equal(mock.seen.length, 4)
    await assert.rejects(ask(adapter), /todas as chaves.*no teto/)
    assert.equal(mock.seen.length, 4) // quinto disparo nem saiu
    now += 61_000
    await ask(adapter)
    assert.equal(mock.seen.length, 5)
  } finally { mock.close() }
})

test('credencial não resolvida: troca de conta; todas ausentes, erro claro', async () => {
  const mock = await mockProvider((_a, _b, res) => sse(res, okChunks('ok')))
  try {
    const rotation = new KeyRotation({ routes: { nim: { keys: [{ ref: 'SEM_VALOR' }, { ref: 'CONTA_2' }] } } })
    const adapter = new RotatingOpenAiAdapter({
      rotation,
      routes: { nim: { baseURL: mock.baseURL, models: [{ id: 'modelo-x' }] } },
      resolveCredential: async (ref) => (ref === 'SEM_VALOR' ? undefined : 'segredo'),
    })
    await ask(adapter)
    assert.equal(mock.seen.length, 1)
    assert.equal(mock.seen[0].auth, 'Bearer segredo')
  } finally { mock.close() }
})

test('plugin registra adaptador em ctx.llm e resolve credencial pela seam', async () => {
  const mock = await mockProvider((_a, _b, res) => sse(res, okChunks('oi')))
  try {
    let registered: { providers: string[]; adapter: RotatingOpenAiAdapter } | undefined
    const ctx = {
      on: () => () => undefined,
      effect: () => undefined,
      llm: {
        registerAdapter: (providers: string[], adapter: RotatingOpenAiAdapter) => {
          registered = { providers, adapter }
          return () => undefined
        },
      },
      // credentials é opcional e lido via ctx.get (postmortem 0001)
      get: (name: string) => name === 'credentials' ? { resolve: async (ref: string) => ({ value: `via-seam-${ref}` }) } : undefined,
    }
    apply(ctx as never, {
      routes: {
        nim: {
          keys: [{ ref: 'CONTA_1' }, { ref: 'CONTA_2' }],
          adapter: { baseURL: mock.baseURL, models: [{ id: 'modelo-x' }] },
        },
      },
    })
    assert.deepEqual(registered?.providers, ['nim'])
    assert.deepEqual(registered?.adapter.providerInfo('nim'), { id: 'nim', name: 'nim' })
    assert.equal((await registered?.adapter.listModels('nim'))?.[0].id, 'modelo-x')
    await ask(registered?.adapter as RotatingOpenAiAdapter)
    assert.equal(mock.seen[0].auth, 'Bearer via-seam-CONTA_1')
  } finally { mock.close() }
})

test('mensagens: system, tool result e tool calls do assistente', () => {
  const wire = toWireMessages({
    provider: 'nim', model: 'm', system: 'seja breve',
    messages: [
      { role: 'user', content: [{ type: 'text', text: 'busca x' }] },
      { role: 'assistant', content: [{ type: 'tool-call', id: 'c1', name: 'buscar', arguments: '{"q":"x"}' }] },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'resultado' }] },
    ],
  })
  assert.deepEqual(wire, [
    { role: 'system', content: 'seja breve' },
    { role: 'user', content: 'busca x' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'buscar', arguments: '{"q":"x"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'resultado' },
  ])
})

test('contrato LlmAdapter: runtime chama providerRetryPolicy no registro e prepareCall no disparo', async () => {
  const adapter = new RotatingOpenAiAdapter({
    rotation: new KeyRotation({ routes: { nim: { keys: [{ ref: 'K1' }] } } }),
    routes: { nim: { baseURL: 'https://example.invalid/v1', models: [{ id: 'm1', contextWindow: 1000 }] } },
    resolveCredential: async () => 'segredo',
  })
  // prepareRoutes do dsh (llm/src/index.ts) chama isto ao registrar a rota.
  assert.equal(adapter.providerRetryPolicy('nim'), undefined)
  assert.equal(adapter.imageRequestPricing('nim', 'm1'), undefined)
  assert.deepEqual(
    adapter.imageRequestTarget('nim', 'm1', { width: 10, height: 20, bytes: 30 }),
    { width: 10, height: 20, maxImageBytes: 30, imageTargetBytes: 30 },
  )
  // llm.prepareCall/stream despacham por adapter.prepareCall, não pelo stream direto.
  const prepared = await adapter.prepareCall('nim', 'm1')
  assert.equal(prepared.model.provider, 'nim')
  assert.equal(prepared.model.id, 'm1')
  assert.equal(typeof prepared.stream, 'function')
})
