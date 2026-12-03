import { timingSafeEqual } from 'node:crypto'
import { pageKey, storedPages } from './agent-ranked-pages'

// 词库审核（负责人 2026-12-03）：pending 待审核 / ok 能做 / issue 有问题。
export const REVIEW_STATUSES = ['pending', 'ok', 'issue'] as const
export type ReviewStatus = typeof REVIEW_STATUSES[number]
export const REVIEW_LABELS: Record<ReviewStatus, string> = { pending: '待审核', ok: '能做', issue: '有问题' }

// 给奇心 Agent 的词（/api/agent/reviewed-words，奇心 Agent「取词来源」里加成一个 API 接口）。格式就是奇心 Agent 的标准格式：
// {words:[{word, category 游戏/应用, subcategory, volume, links:[{url, title, site}]}]}。
// 链接两种都用（负责人 2026-12-03）：先给排名词的页面（竞品下载站在百度有排名的页，带标题），
// 再给竞品日收里同一个词的文章页（没有标题）；同一页只给一次，最多 5 条。没有链接的词不给。
export type WordLink = { url: string; title: string; site: string }
export type ReviewedWord = { word: string; category: '游戏' | '应用'; subcategory: string | null; volume: number | null; links: WordLink[] }

export function mergeWordLinks(rankPages: unknown, articleUrls: string[], max = 5): WordLink[] {
  const out: WordLink[] = []
  const seen = new Set<string>()
  const push = (url: string, title: string, site: string) => {
    const page = pageKey(url)
    if (!page || seen.has(page.key) || /^wap\./i.test(new URL(page.href).hostname) || out.length >= max) return
    seen.add(page.key)
    out.push({ url: page.href, title, site: site || page.host })
  }
  const ranked = storedPages(rankPages)
  // 有标题的先给，没标题的排在后面（排名页一般都有标题）。
  for (const p of ranked.filter(p => p.title)) push(p.url, p.title, p.site)
  for (const p of ranked.filter(p => !p.title)) push(p.url, '', p.site)
  for (const url of articleUrls) push(url, '', '')
  return out
}

type Result = { data: unknown[] | null; error: unknown }
type Query = PromiseLike<Result> & {
  eq(column: string, value: unknown): Query
  in(column: string, values: unknown[]): Query
  not(column: string, operator: string, value: unknown): Query
  order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): Query
  limit(count: number): Query
}
export type ReviewedWordsService = { from(table: string): { select(columns: string): Query } }

const headers = { 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' }
const BATCH = 50
function safeEqual(actual: string, expected: string): boolean {
  const a = Buffer.from(actual)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
function chunks<T>(list: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

type VolumeRow = { keyword: string; content_category: string | null; content_subcategory: string | null; volume: number | null }

// GET /api/agent/reviewed-words（Bearer 密钥，和排名词同一套）：
//   不带参数：审核为「能做」的游戏 / 应用词，最近审核的在前，最多 limit 个（默认 1000）。
//   ?words=词1,词2（最多 100 个）：只查这几个词的链接，不管审核状态（奇心 Agent 给链接不够的词补链接用）。
export function createReviewedWordsHandler(deps: { getService: () => ReviewedWordsService; getKeys: () => (string | undefined)[] }) {
  return async function GET(request: Request) {
    const expected = deps.getKeys().map(key => (key ?? '').trim()).filter(key => key.length >= 24)
    if (expected.length === 0) return Response.json({ error: '取词密钥尚未配置' }, { status: 503, headers })
    const authorization = request.headers.get('authorization') ?? ''
    const actual = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : ''
    if (!expected.map(key => safeEqual(actual, key)).some(Boolean)) return Response.json({ error: '取词认证失败' }, { status: 401, headers })

    const url = new URL(request.url)
    const asked = (url.searchParams.get('words') ?? '').split(',').map(w => w.trim()).filter(w => w && w.length <= 100)
    const limit = Math.min(1000, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '', 10) || 1000))
    try {
      const service = deps.getService()
      let rows: VolumeRow[]
      if (asked.length) {
        const words = [...new Set(asked)].slice(0, 100)
        const parts = await Promise.all(chunks(words, BATCH).map(batch => service.from('keyword_volume')
          .select('keyword, content_category, content_subcategory, volume').in('keyword', batch)))
        if (parts.some(p => p.error)) throw new Error('keyword_volume')
        const known = new Map(parts.flatMap(p => (p.data ?? []) as VolumeRow[]).map(r => [r.keyword, r]))
        rows = words.map(word => known.get(word) ?? { keyword: word, content_category: null, content_subcategory: null, volume: null })
      } else {
        const r = await service.from('keyword_volume')
          .select('keyword, content_category, content_subcategory, volume')
          .eq('review_status', 'ok')
          .in('content_category', ['游戏', '应用'])
          .order('review_at', { ascending: false, nullsFirst: false })
          .limit(limit)
        if (r.error) throw new Error('keyword_volume')
        rows = (r.data ?? []) as VolumeRow[]
      }
      const keywords = rows.map(r => r.keyword)
      const rankPages = new Map<string, unknown>()
      const articles = new Map<string, string[]>()
      for (const batch of chunks(keywords, BATCH)) {
        const [ranked, raw] = await Promise.all([
          service.from('keyword_rank_pages').select('keyword, pages').in('keyword', batch),
          service.from('raw_keywords').select('keyword, source_url').in('keyword', batch)
            .not('source_url', 'is', null).order('content_date', { ascending: false, nullsFirst: false }).limit(1000),
        ])
        // 排名页表读不到（还没建）不算错，只是少一种链接；竞品日收同理。
        for (const row of (ranked.error ? [] : ranked.data ?? []) as { keyword: string; pages: unknown }[]) rankPages.set(row.keyword, row.pages)
        for (const row of (raw.error ? [] : raw.data ?? []) as { keyword: string; source_url: string | null }[]) {
          if (!row.source_url) continue
          const list = articles.get(row.keyword) ?? []
          list.push(row.source_url)
          articles.set(row.keyword, list)
        }
      }
      const words: ReviewedWord[] = []
      for (const row of rows) {
        const category = row.content_category === '游戏' || row.content_category === '应用' ? row.content_category : null
        if (!category && !asked.length) continue
        const links = mergeWordLinks(rankPages.get(row.keyword), articles.get(row.keyword) ?? [])
        if (!links.length) continue
        words.push({ word: row.keyword, category: (category ?? '') as ReviewedWord['category'], subcategory: row.content_subcategory, volume: row.volume, links })
      }
      return Response.json({ words, total: words.length }, { headers })
    } catch (error) {
      console.error('Reviewed words failed:', error)
      return Response.json({ error: '读取失败，请稍后再试' }, { status: 500, headers })
    }
  }
}
