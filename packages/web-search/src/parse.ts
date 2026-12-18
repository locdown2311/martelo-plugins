export interface Source { url: string; title: string; snippet?: string }

function decode(text: string): string {
  const chars: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
  return text.replace(/&(amp|lt|gt|quot|apos|nbsp|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, raw: string) => {
    const entity = raw.toLowerCase()
    if (entity[0] !== '#') return chars[entity]
    const n = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1))
    return n > 0 && n <= 0x10ffff && (n < 0xd800 || n > 0xdfff) ? String.fromCodePoint(n) : ' '
  })
}

function clean(text: string): string {
  return decode(text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<\/?(?:b|em|strong|i|mark)>/gi, '').replace(/<[^>]{0,2048}>/g, ' '))
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim()
}

function source(raw: unknown, title: unknown, snippet: unknown): Source[] {
  if (typeof raw !== 'string' || raw.length > 8192 || typeof title !== 'string') return []
  let url: URL
  try { url = new URL(raw) } catch { return [] }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return []
  const label = clean(title).slice(0, 300)
  const summary = typeof snippet === 'string' ? clean(snippet).slice(0, 750) : ''
  return label ? [{ url: url.href, title: label, ...(summary ? { snippet: summary } : {}) }] : []
}

export function parseBing(xml: string): Source[] {
  if (!/<rss\b/i.test(xml)) throw Error('RSS inválido')
  return xml.split(/<item\b[^>]*>/i).slice(1, 51).flatMap(item => {
    const link = item.match(/<link>([\s\S]*?)<\/link>/i)?.[1]
    return source(link && clean(link), item.match(/<title>([\s\S]*?)<\/title>/i)?.[1],
      item.match(/<description>([\s\S]*?)<\/description>/i)?.[1])
  })
}

export function parseDuck(html: string): Source[] {
  if (/anomaly\.js|challenge-form/i.test(html)) throw Error('verificação necessária')
  return html.split(/<a\s+(?=[^>]{0,2048}\bresult__a\b)/i).slice(1, 51).flatMap(item => {
    const tag = item.slice(0, item.indexOf('>'))
    const href = tag.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1]
    if (!href) return []
    let url: URL
    try { url = new URL(decode(href), 'https://duckduckgo.com') } catch { return [] }
    const link = /(^|\.)duckduckgo\.com$/.test(url.hostname) ? url.searchParams.get('uddg') : url.href
    return source(link, item.match(/>([\s\S]*?)<\/a>/i)?.[1],
      item.match(/\bresult__snippet\b[^>]*>([\s\S]*?)<\/(?:a|div)>/i)?.[1])
  })
}

export function parseSearx(json: string): Source[] {
  const data = JSON.parse(json)
  if (!Array.isArray(data?.results)) throw Error('JSON inválido')
  return data.results.slice(0, 50).flatMap((r: Record<string, unknown>) => source(r?.url, r?.title, r?.content))
}
