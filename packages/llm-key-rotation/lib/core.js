/**
 * Núcleo da rotação de chaves, portado do llama-studio (`src/nim.rs` + medidor
 * `apiUse2`): várias chaves por rota, janela móvel de 60 s por chave, escolha
 * pela maior folga, vagas reservadas para a conversa, 429 fecha a porta pelo
 * Retry-After e limite diário recusa na hora caindo em outra chave.
 * Segredo nunca entra aqui: chave é só referência (`apiKeyEnv`/seam de
 * credenciais do dsh), validada como nome de variável de ambiente.
 */

                            
                                                                         
             
     
                                                                             
                                                                              
                                                                           
     
              
                                                                     
                
 

                              
                   
                                                                               
                       
 

                                 
                                     
                                                                 
                            
                                                                  
                               
     
                                                                            
                                                                              
                                                                    
     
                               
                                                                                  
                        
 

/** Teto padrão por chave/conta: 40 pedidos por minuto. */
export const DEFAULT_RPM = 40

                                            

                           
             
               
                
               
                        
                   
                       
              
 

                             
               
               
                
               
                  
 

/** Códigos de falha do dsh que justificam trocar de chave (ver llm/error.ts). */
export const ROTATABLE_CODES = new Set([
  'RATE_LIMIT', 'QUOTA', 'ACCOUNT_QUOTA',
  'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'AUTH', 'ACCOUNT_TOKEN_INVALID',
])

const REF_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/

/** Quanto usar de um limite por minuto: folga de 5% (mínimo 1 a partir de 10). */
export function budgetOf(max        )         {
  if (max <= 0) return 0
  return max >= 10 ? max - Math.max(1, Math.floor(max / 20)) : Math.max(1, max)
}

/** Vagas reservadas para a conversa: um quarto do orçamento. */
export function reserveOf(budget        , ratio = 0.25)         {
  return budget >= 4 ? Math.ceil(budget * ratio) : 0
}

                    
                   
                
                 
                
                
                   
                       
               
                
               
 

const WINDOW_MS = 60_000

export class KeyRotation {
                   routes = new Map                    ()
                   cursors = new Map                ()
                   onExhausted                 
                   waitTimeoutMs        
                   defaultCooldownMs        
                   credentialCooldownMs        
                   now              

  constructor(config                , now               = Date.now) {
    if (!config?.routes || Object.keys(config.routes).length === 0) {
      throw new Error('llm-key-rotation: configure ao menos uma rota em routes')
    }
    this.defaultCooldownMs = config.defaultCooldownMs ?? 60_000
    this.credentialCooldownMs = config.credentialCooldownMs ?? 3_600_000
    this.onExhausted = config.onExhausted ?? 'wait'
    this.waitTimeoutMs = config.waitTimeoutMs ?? 75_000
    this.now = now
    for (const [route, routeConfig] of Object.entries(config.routes)) {
      if (!routeConfig.keys?.length) throw new Error(`llm-key-rotation: rota "${route}" sem chaves`)
      const seen = new Set        ()
      this.routes.set(route, routeConfig.keys.map((key) => {
        if (!REF_PATTERN.test(key.ref ?? '')) {
          throw new Error(`llm-key-rotation: ref "${key.ref}" inválida — use o nome da referência (ex.: NVIDIA_API_KEY_1), nunca o valor da chave`)
        }
        if (seen.has(key.ref)) throw new Error(`llm-key-rotation: ref duplicada "${key.ref}" na rota "${route}"`)
        seen.add(key.ref)
        const budget = budgetOf(key.rpm ?? DEFAULT_RPM)
        return {
          config: key, budget, reserve: reserveOf(budget, routeConfig.reserveRatio),
          hits: [], dayKey: '', usedToday: 0, cooldownUntil: 0, calls: 0, tokens: 0, fails: 0,
        }
      }))
    }
  }

          prune(key          , at        )       {
    key.hits = key.hits.filter((t) => at - t < WINDOW_MS)
    const day = new Date(at).toISOString().slice(0, 10)
    if (key.dayKey !== day) { key.dayKey = day; key.usedToday = 0 }
  }

          available(key          , at        , priority          )          {
    this.prune(key, at)
    if (at < key.cooldownUntil) return false
    if (key.config.daily && key.usedToday >= key.config.daily) return false
    if (key.budget > 0) {
      const limit = priority === 'main' ? key.budget : key.budget - key.reserve
      if (key.hits.length >= limit) return false
    }
    return true
  }

  /** Folga relativa 0..1 (1 = vazia); chave sem limite conhecido = folga cheia. */
          slack(key          , at        )         {
    this.prune(key, at)
    let slack = 1
    if (key.budget > 0) slack = Math.min(slack, 1 - key.hits.length / key.budget)
    if (key.config.daily) slack = Math.min(slack, 1 - key.usedToday / key.config.daily)
    return slack
  }

  /**
   * Escolhe a próxima chave em rodízio entre as contas (cada disparo vai para
   * uma chave, sem esgotar uma para depois trocar), pulando quem está no teto
   * da janela deslizante, em cooldown ou no limite diário. Entre as
   * disponíveis prefere a de maior folga; o cursor garante a distribuição.
   * Retorna a referência já com a vaga reservada, ou undefined se todas
   * estiverem no teto — use acquireAsync para enfileirar aguardando a janela.
   */
  acquire(route        , priority           = 'main')                     {
    const keys = this.routes.get(route)
    if (!keys) return undefined
    const at = this.now()
    const start = this.cursors.get(route) ?? 0
    let best                      
    let bestIndex = -1
    let bestSlack = -1
    for (let offset = 0; offset < keys.length; offset++) {
      const index = (start + offset) % keys.length
      const key = keys[index]
      if (!this.available(key, at, priority)) continue
      const slack = this.slack(key, at)
      // Folga claramente maior vence; empate (o caso comum) segue o rodízio.
      if (slack > bestSlack + 1e-9) { best = key; bestIndex = index; bestSlack = slack }
    }
    if (!best) return undefined
    this.cursors.set(route, (bestIndex + 1) % keys.length)
    this.reserve(best, at)
    return best.config.ref
  }

          reserve(key          , at        ) {
    key.hits.push(at)
    key.usedToday += 1
    key.calls += 1
  }

  /** O reenvio textual também consome uma vaga, sem trocar de conta. */
  reserveRetry(route        , ref        )          {
    const key = this.find(route, ref)
    const at = this.now()
    if (!key || !this.available(key, at, 'main')) return false
    this.reserve(key, at)
    return true
  }

  /** Quando a próxima vaga abre (ms desde epoch), ou undefined se há vaga. */
  nextSlotAt(route        , priority           = 'main')                     {
    const keys = this.routes.get(route)
    if (!keys) return undefined
    const at = this.now()
    let earliest                    
    for (const key of keys) {
      this.prune(key, at)
      if (this.available(key, at, priority)) return undefined
      let ready = at
      if (key.cooldownUntil > ready) ready = key.cooldownUntil
      if (key.budget > 0) {
        const limit = priority === 'main' ? key.budget : key.budget - key.reserve
        if (key.hits.length >= limit && key.hits.length > 0) {
          ready = Math.max(ready, key.hits[key.hits.length - limit] + WINDOW_MS)
        }
      }
      if (key.config.daily && key.usedToday >= key.config.daily) continue // só amanhã
      if (earliest === undefined || ready < earliest) earliest = ready
    }
    return earliest
  }

  /**
   * Como acquire, mas com todas as chaves no teto enfileira aguardando a
   * próxima janela abrir (onExhausted: 'wait', padrão) até waitTimeoutMs;
   * com 'fail' — ou estourando a espera — lança erro claro. Nunca dispara
   * acima do teto de nenhuma chave.
   */
  async acquireAsync(
    route        ,
    priority           = 'main',
    sleep                                = (ms) => new Promise((r) => setTimeout(r, ms)),
  )                  {
    const deadline = this.now() + this.waitTimeoutMs
    for (;;) {
      const ref = this.acquire(route, priority)
      if (ref) return ref
      if (this.onExhausted === 'fail') {
        throw new Error(`llm-key-rotation: todas as chaves da rota "${route}" estão no teto/cooldown`)
      }
      const nextAt = this.nextSlotAt(route, priority)
      if (nextAt === undefined || nextAt > deadline) {
        throw new Error(`llm-key-rotation: fila da rota "${route}" estourou a espera de ${this.waitTimeoutMs} ms (todas as chaves no teto)`)
      }
      await sleep(Math.max(1, nextAt - this.now()))
    }
  }

  /** Registra sucesso (tokens para o medidor). */
  recordSuccess(route        , ref        , tokens = 0)       {
    const key = this.find(route, ref)
    if (key) key.tokens += Math.max(0, tokens)
  }

  /**
   * Registra falha. Se o código é rotacionável, põe a chave em cooldown
   * (Retry-After quando presente) e diz se há outra chave para tentar.
   */
  recordFailure(route        , ref        , code        , retryAfterMs         )                      {
    const key = this.find(route, ref)
    if (!key) return { rotate: false }
    key.fails += 1
    if (!ROTATABLE_CODES.has(code)) return { rotate: false }
    const credential = code === 'INVALID_CREDENTIAL' || code === 'MISSING_CREDENTIAL' || code === 'AUTH'
    const cooldown = retryAfterMs && retryAfterMs > 0
      ? retryAfterMs
      : credential ? this.credentialCooldownMs : this.defaultCooldownMs
    key.cooldownUntil = Math.max(key.cooldownUntil, this.now() + cooldown)
    return { rotate: this.peek(route) !== undefined }
  }

  /** Próxima chave disponível sem reservar vaga. */
  peek(route        , priority           = 'main')                     {
    const keys = this.routes.get(route)
    if (!keys) return undefined
    const at = this.now()
    let best                      
    let bestSlack = -1
    for (const key of keys) {
      if (!this.available(key, at, priority)) continue
      const slack = this.slack(key, at)
      if (slack > bestSlack) { best = key; bestSlack = slack }
    }
    return best?.config.ref
  }

          find(route        , ref        )                       {
    return this.routes.get(route)?.find((k) => k.config.ref === ref)
  }

  /** Medidor somando todas as chaves da rota (o `apiUse2` do Studio). */
  meter(route        )                         {
    const keys = this.routes.get(route)
    if (!keys) return undefined
    const at = this.now()
    const meters = keys.map((key)           => {
      this.prune(key, at)
      return {
        ref: key.config.ref, calls: key.calls, tokens: key.tokens, fails: key.fails,
        usedLastMinute: key.hits.length, usedToday: key.usedToday,
        cooldownUntil: key.cooldownUntil,
        free: key.budget > 0 ? Math.max(0, key.budget - key.hits.length) : Number.POSITIVE_INFINITY,
      }
    })
    return {
      route,
      calls: meters.reduce((s, k) => s + k.calls, 0),
      tokens: meters.reduce((s, k) => s + k.tokens, 0),
      fails: meters.reduce((s, k) => s + k.fails, 0),
      keys: meters,
    }
  }

  meters()               {
    return [...this.routes.keys()].map((r) => this.meter(r)              )
  }
}
