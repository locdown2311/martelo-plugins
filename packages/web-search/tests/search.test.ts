import assert from 'node:assert/strict'
import { test } from 'node:test'
import { apply, createProvider, inject } from '../src/index.ts'
import { parseBing, parseDuck, parseSearx } from '../src/parse.ts'

const rss = `<rss><channel>
<item><title>A &amp; B</title><link>https://example.org/abc?q=a&amp;b=2</link><description>Texto &#231;</description></item>
<item><title><![CDATA[Segunda]]></title><link>https://example.org/dois</link></item>
<item><title>Segunda</title><link>https://example.org/dois</link></item>
<item><title>Ruim</title><link>javascript:alert(1)</link></item>
</channel></rss>`
const html = `<a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.net%2Fdocs&amp;rut=xyz">Página <b>oficial</b></a>
<a class="result__snippet">Uma <b>descrição</b>.</a>`

test('registro oficial reconhece Martelo Web sem exigir chave ou conta',()=>{
  assert.deepEqual(inject,['web'])
  const items = new Map()
  apply({web:{registerSearchProvider(p){ items.set(p.id,p); return ()=>{items.delete(p.id)} }}})
  const item=items.get('martelo-web')
  assert.equal(item.title,'Martelo Web')
  assert.ok(item.description.en && item.description.pt && item.available())
})

test('resultados seguros, URLs diretas e texto simples',()=>{
  assert.deepEqual(parseBing(rss)[0],{url:'https://example.org/abc?q=a&b=2',title:'A & B',snippet:'Texto ç'})
  assert.equal(parseBing(rss)[1].title,'Segunda')
  assert.deepEqual(parseDuck(html),[{url:'https://example.net/docs',title:'Página oficial',snippet:'Uma descrição.'}])
  assert.deepEqual(parseSearx(JSON.stringify({results:[{url:'file:///test',title:'a'},{url:'https://a:b@test.com',title:'b'}]})),[])
})

test('SubQ e NVIDIA usam a mesma pesquisa sem credenciais, respeitando maxResults e cache',async()=>{
  let calls=0
  const provider=createProvider({},async(url,opts)=>{
    calls++
    assert.equal(new URL(String(url)).hostname,'www.bing.com')
    assert.equal(new URL(String(url)).searchParams.get('q'),'C++ & física')
    assert.equal(opts?.credentials,'omit')
    assert.equal(opts?.redirect,'error')
    assert.deepEqual([...new Headers(opts?.headers).keys()],['user-agent'])
    return new Response(rss)
  })
  const a=await provider.search({query:'C++ & física',llmProvider:'subq',maxResults:1})
  assert.equal(a.truncated,true)
  a.sources[0].title='alterado'
  const b=await provider.search({query:'C++ & física',llmProvider:'nim',maxResults:5})
  assert.equal(b.truncated,false)
  assert.equal(b.sources.length,2)
  assert.equal(b.sources[0].title,'A & B')
  assert.equal(calls,1)
})

test('429 respeita pausa e usa DuckDuckGo sem consultar DeepSeek',async()=>{
  const calls:string[]=[]
  const p=createProvider({cacheSeconds:0},async url=>{
    calls.push(new URL(String(url)).hostname)
    return calls.length===1 ? new Response('',{status:429,headers:{'retry-after':'120'}}) : new Response(html)
  })
  for(let i=0;i<2;i++) assert.equal((await p.search({query:'teste'})).sources[0].url,'https://example.net/docs')
  assert.deepEqual(calls,['www.bing.com','html.duckduckgo.com','html.duckduckgo.com'])
})

test('SearXNG configurado fica exclusivo e falhas não vazam a consulta', async()=>{
  let hits=0
  const p=createProvider({searxngUrl:'http://localhost:8080/base/'},async url=>{
    hits++
    assert.equal(new URL(String(url)).pathname,'/base/search')
    return hits===1?Response.json({results:[{url:'https://docs.example.org/',title:'Docs',content:'Texto'}]}):new Response('segredo',{status:500})
  })
  assert.equal((await p.search({query:'web'})).sources[0].snippet,'Texto')
  await assert.rejects(p.search({query:'segredo'}),e=>String(e).includes('500')&&!String(e).includes('segredo'))
  assert.equal(hits,2)
  assert.throws(()=>createProvider({searxngUrl:'http://example.com'}))
  assert.throws(()=>createProvider({engines:['searxng']}))
})

test('cancelamento não aciona o próximo mecanismo e cache não ignora sinal',async()=>{
  const controller=new AbortController()
  let calls=0
  const p=createProvider({},async()=>{ calls++;controller.abort();return new Response(rss) })
  await assert.rejects(p.search({query:'test'},controller.signal),{name:'AbortError'})
  await assert.rejects(p.search({query:'test'},controller.signal),{name:'AbortError'})
  assert.equal(calls,1)
})

test('desafio e excesso de dados são falhas explícitas e não fontes',async()=>{
  const p=createProvider({},async url=>new Response(String(url).includes('bing.com')?'x'.repeat(1500001):'<form id="challenge-form"></form>'))
  await assert.rejects(p.search({query:'test'}),/verificação/)
  await assert.rejects(p.search({query:' '}),/consulta/)
  assert.deepEqual(await p.search({query:'test',maxResults:0}),{sources:[],truncated:false})
})
