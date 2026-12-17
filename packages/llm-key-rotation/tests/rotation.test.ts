import { test } from 'node:test'
import assert from 'node:assert/strict'
import { KeyRotation, budgetOf, reserveOf } from '../src/core.ts'
import { apply } from '../src/index.ts'

test('folga: orçamento e reserva como no llama-studio', () => {
  assert.equal(budgetOf(40), 38) // NIM: 40/min, usa 38
  assert.equal(budgetOf(10), 9)
  assert.equal(budgetOf(5), 5)
  assert.equal(reserveOf(38), 10)
  assert.equal(reserveOf(3), 0)
})

test('escolhe a chave com maior folga e distribui', () => {
  let now = 1_000_000
  const r = new KeyRotation({ routes: { nim: { keys: [
    { ref: 'NVIDIA_API_KEY_1', rpm: 40 }, { ref: 'NVIDIA_API_KEY_2', rpm: 40 },
  ] } } }, () => now)
  const picks = [r.acquire('nim'), r.acquire('nim'), r.acquire('nim'), r.acquire('nim')]
  assert.deepEqual(picks, ['NVIDIA_API_KEY_1', 'NVIDIA_API_KEY_2', 'NVIDIA_API_KEY_1', 'NVIDIA_API_KEY_2'])
  now += 61_000 // janela móvel esvazia
  assert.equal(r.meter('nim')?.keys[0].usedLastMinute, 0)
})

test('429 põe em cooldown pelo Retry-After e troca de chave', () => {
  let now = 0
  const r = new KeyRotation({ routes: { nim: { keys: [
    { ref: 'KEY_A', rpm: 40 }, { ref: 'KEY_B', rpm: 40 },
  ] } } }, () => now)
  assert.equal(r.acquire('nim'), 'KEY_A')
  assert.deepEqual(r.recordFailure('nim', 'KEY_A', 'RATE_LIMIT', 30_000), { rotate: true })
  assert.equal(r.acquire('nim'), 'KEY_B')
  now += 31_000
  assert.equal(r.peek('nim'), 'KEY_A') // cooldown acabou, folga maior
})

test('credencial inválida: cooldown longo; sem outra chave, não rotaciona', () => {
  const r = new KeyRotation({ routes: { x: { keys: [{ ref: 'ONLY_KEY' }] } } }, () => 0)
  r.acquire('x')
  assert.deepEqual(r.recordFailure('x', 'ONLY_KEY', 'INVALID_CREDENTIAL'), { rotate: false })
  assert.equal(r.acquire('x'), undefined)
})

test('erro não rotacionável não põe cooldown', () => {
  const r = new KeyRotation({ routes: { x: { keys: [{ ref: 'K1' }, { ref: 'K2' }] } } }, () => 0)
  r.acquire('x')
  assert.deepEqual(r.recordFailure('x', 'K1', 'CONTEXT_WINDOW_EXCEEDED'), { rotate: false })
  assert.equal(r.peek('x'), 'K2') // sem cooldown: K1 segue no rodízio, K2 tem mais folga
})

test('limite diário recusa e cai na outra chave; medidor soma tudo', () => {
  const r = new KeyRotation({ routes: { nim: { keys: [
    { ref: 'KEY_A', daily: 2 }, { ref: 'KEY_B', daily: 100 },
  ] } } }, () => 0)
  r.acquire('nim'); r.acquire('nim') // distribui pela folga diária
  r.recordSuccess('nim', 'KEY_A', 100)
  r.recordSuccess('nim', 'KEY_B', 50)
  const meter = r.meter('nim')
  assert.equal(meter?.calls, 2)
  assert.equal(meter?.tokens, 150)
  assert.equal(meter?.keys.length, 2)
})

test('reserva: fundo para antes, conversa usa a reserva', () => {
  const r = new KeyRotation({ routes: { nim: { keys: [{ ref: 'KEY_A', rpm: 8 }] } } }, () => 0)
  // orçamento 8, reserva 2 => fundo até 6
  for (let i = 0; i < 6; i++) assert.equal(r.acquire('nim', 'background'), 'KEY_A')
  assert.equal(r.acquire('nim', 'background'), undefined)
  assert.equal(r.acquire('nim', 'main'), 'KEY_A')
})

test('ref com valor de segredo é recusada', () => {
  assert.throws(
    () => new KeyRotation({ routes: { x: { keys: [{ ref: 'nvapi-abc123' }] } } }),
    /nunca o valor da chave/,
  )
})

test('plugin: request-error rotacionável pede retry com a próxima chave', async () => {
  let listener: ((p: unknown, next: () => Promise<unknown>) => Promise<unknown>) | undefined
  const ctx = {
    on: (_e: string, fn: typeof listener) => { listener = fn; return () => undefined },
    effect: () => undefined,
  }
  apply(ctx as never, { routes: { nim: { keys: [{ ref: 'KEY_A' }, { ref: 'KEY_B' }] } } })
  const next = async () => 'downstream'
  const decision = await listener?.(
    { provider: 'nim', failure: { code: 'QUOTA', providerRetryAfterMs: 5000 } }, next,
  )
  assert.deepEqual(decision, { kind: 'retry' })
  const other = await listener?.(
    { provider: 'desconhecida', failure: { code: 'QUOTA' } }, next,
  )
  assert.equal(other, 'downstream')
})

test('rodízio entre contas: cada disparo vai para uma chave, sem esgotar', () => {
  const r = new KeyRotation({ routes: { nim: { keys: [
    { ref: 'CONTA_1' }, { ref: 'CONTA_2' }, { ref: 'CONTA_3' },
  ] } } }, () => 0)
  const picks = Array.from({ length: 9 }, () => r.acquire('nim'))
  assert.deepEqual(picks, [
    'CONTA_1', 'CONTA_2', 'CONTA_3', 'CONTA_1', 'CONTA_2', 'CONTA_3',
    'CONTA_1', 'CONTA_2', 'CONTA_3',
  ])
  // medidor: carga repartida igualmente entre as contas
  assert.deepEqual(r.meter('nim')?.keys.map((k) => k.calls), [3, 3, 3])
})

test('teto padrão 40/min por chave: nunca estoura, janela deslizante libera', () => {
  let now = 0
  const r = new KeyRotation({ routes: { nim: { keys: [{ ref: 'CONTA_1' }] } } }, () => now)
  let ok = 0
  while (r.acquire('nim')) ok += 1
  assert.ok(ok <= 40, `disparou ${ok} acima do teto de 40/min`)
  assert.equal(ok, 38) // orçamento com folga de 5% sobre o teto de 40, como no Studio
  now += 61_000 // janela deslizante esvaziou
  assert.equal(r.acquire('nim'), 'CONTA_1')
})

test('teto configurável por chave respeitado no rodízio', () => {
  const r = new KeyRotation({ routes: { nim: { keys: [
    { ref: 'CONTA_1', rpm: 2 }, { ref: 'CONTA_2', rpm: 2 },
  ] } } }, () => 0)
  const picks = Array.from({ length: 6 }, () => r.acquire('nim'))
  assert.deepEqual(picks, ['CONTA_1', 'CONTA_2', 'CONTA_1', 'CONTA_2', undefined, undefined])
})

test('todas no teto + onExhausted fail: erro claro, sem estourar', async () => {
  const r = new KeyRotation({
    onExhausted: 'fail',
    routes: { nim: { keys: [{ ref: 'CONTA_1', rpm: 1 }] } },
  }, () => 0)
  assert.equal(await r.acquireAsync('nim'), 'CONTA_1')
  await assert.rejects(r.acquireAsync('nim'), /todas as chaves.*no teto/)
})

test('todas no teto + wait: enfileira e dispara quando a janela abre', async () => {
  let now = 0
  const r = new KeyRotation({
    onExhausted: 'wait', waitTimeoutMs: 120_000,
    routes: { nim: { keys: [{ ref: 'CONTA_1', rpm: 1 }, { ref: 'CONTA_2', rpm: 1 }] } },
  }, () => now)
  assert.equal(await r.acquireAsync('nim'), 'CONTA_1')
  assert.equal(await r.acquireAsync('nim'), 'CONTA_2')
  const slept: number[] = []
  const ref = await r.acquireAsync('nim', 'main', async (ms) => { slept.push(ms); now += ms })
  assert.equal(ref, 'CONTA_1') // rodízio continua depois da espera
  assert.deepEqual(slept, [60_000]) // esperou a janela deslizante abrir
})

test('wait com espera curta demais: recusa sem estourar o teto', async () => {
  const r = new KeyRotation({
    onExhausted: 'wait', waitTimeoutMs: 5_000,
    routes: { nim: { keys: [{ ref: 'CONTA_1', rpm: 1 }] } },
  }, () => 0)
  await r.acquireAsync('nim')
  await assert.rejects(r.acquireAsync('nim'), /estourou a espera/)
})
