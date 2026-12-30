import { createHash, timingSafeEqual } from 'node:crypto'
import { parseSourceRules, SOURCE_RULES_KEY } from './source-rules'
import type { ReviewedWordsService } from './word-review'

// 奇心 Agent 同步链接过滤规则（只读，和取词同一套密钥）：只给启用的规则。version 变了 Agent 才往各电脑下发。
const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}
export function createSourceRulesHandler(deps: { getService: () => ReviewedWordsService; getKeys: () => (string | undefined)[] }) {
  return async function GET(request: Request) {
    const keys = deps.getKeys().map(k => (k ?? '').trim()).filter(k => k.length >= 24)
    if (!keys.length) return Response.json({ error: '取词密钥尚未配置' }, { status: 503, headers })
    const auth = request.headers.get('authorization') ?? ''
    const actual = auth.startsWith('Bearer ') ? auth.slice(7).trim() : ''
    if (!keys.map(k => same(actual, k)).some(Boolean)) return Response.json({ error: '取词认证失败' }, { status: 401, headers })
    const saved = await deps.getService().from('app_settings').select('value').eq('key', SOURCE_RULES_KEY).limit(1)
    // 读不到不能当成「没有规则」：报错，Agent 继续用上次同步到的。
    if (saved.error) return Response.json({ error: '读取失败，请稍后再试' }, { status: 500, headers })
    const rules = parseSourceRules((saved.data?.[0] as { value?: unknown } | undefined)?.value).filter(r => r.on)
      .map(({ id, type, value, action, note }) => ({ id, type, value, action, note }))
    return Response.json({ version: createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16), rules }, { headers })
  }
}
