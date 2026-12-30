import { rotationPage } from './agent-rotation'
import { timingSafeEqual } from 'node:crypto'
import { pageKey, storedPages } from './agent-ranked-pages'
import { AGENT_FEED_SETTINGS_KEY, isBlockedHost, parseAgentFeedSettings } from './agent-feed-settings'
import type { AgentFeedSourceRow } from './agent-feed-sources'
import { parseSourceRules, ruleFor, SOURCE_RULES_KEY, type SourceRule } from './source-rules'


// 给奇心 Agent 的词（/api/agent/reviewed-words，奇心 Agent「取词来源」里加成一个 API 接口）。格式就是奇心 Agent 的标准格式：
// {words:[{word, category 游戏/应用, subcategory, volume, links:[{url, title, site}]}]}。
// 链接两种都用（负责人 2026-12-03）：先给排名词的页面（竞品下载站在百度有排名的页，带标题），
// 再给竞品日收里同一个词的文章页（没有标题）；同一页只给一次，最多 5 条。没有链接的词不给。
export type WordLink = { url: string; title: string; site: string }
export type ReviewedWord = { word: string; category: '游戏' | '应用'; subcategory: string | null; volume: number | null; package?: string; packageId?: string; links: WordLink[] }

// blocked：系统首页设置里「不要的站点」，这些站点（含子域名）的链接不给（负责人 2026-12-03：黑名单在内容发布系统这边去）。
// articleBlocked：「竞品日收（昨日新增）不要的站点」，只去掉文章页里这些站点的链接，排名页照给（负责人 2026-12-07）。
// rules：链接过滤规则（负责人 2026-12-30）里「不打开」的页面不占名额。剩下的不到 keep 条时，用它们补到 keep 条：
// 词照样给，Agent 按同一份规则不打开这些页面，改去搜安卓来源，再不行转人工，不会因为过滤把词漏掉。
export function mergeWordLinks(rankPages: unknown, articleUrls: string[], max = 5, blocked: string[] = [], articleBlocked: string[] = [], rules: SourceRule[] = [], keep = 0): WordLink[] {
  const out: WordLink[] = []
  const held: WordLink[] = []
  const seen = new Set<string>()
  const push = (url: string, title: string, site: string, extra: string[] = []) => {
    const page = pageKey(url)
    if (!page || seen.has(page.key) || /^wap\./i.test(new URL(page.href).hostname) || isBlockedHost(new URL(page.href).hostname, blocked) || isBlockedHost(new URL(page.href).hostname, extra) || out.length >= max) return
    seen.add(page.key)
    const link = { url: page.href, title, site: site || page.host }
    if (rules.length && ruleFor(page.href, rules)?.action === 'block') held.push(link)
    else out.push(link)
  }
  const ranked = storedPages(rankPages)
  // 有标题的先给，没标题的排在后面（排名页一般都有标题）。
  for (const p of ranked.filter(p => p.title)) push(p.url, p.title, p.site)
  for (const p of ranked.filter(p => !p.title)) push(p.url, '', p.site)
  for (const url of articleUrls) push(url, '', '', articleBlocked)
  return [...out, ...held.slice(0, Math.max(0, keep - out.length))]
}

type Result = { data: unknown[] | null; error: unknown }
type Query = PromiseLike<Result> & {
  eq(column: string, value: unknown): Query
  lte(column: string, value: unknown): Query
  in(column: string, values: unknown[]): Query
  not(column: string, operator: string, value: unknown): Query
  order(column: string, options: { ascending: boolean; nullsFirst?: boolean }): Query
  limit(count: number): Query
  range(from: number, to: number): Query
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

async function readCandidates(query: Query, count: number) {
  const rows: VolumeRow[] = []
  const pageSize = 1000
  for (let from = 0; from < count; from += pageSize) {
    const size = Math.min(pageSize, count - from)
    const result = await query.range(from, from + size - 1)
    if (result.error) throw new Error('word_candidates')
    const page = (result.data ?? []) as VolumeRow[]
    rows.push(...page)
    if (page.length < size) break
  }
  return rows
}

type VolumeRow = { keyword: string; content_category: string | null; content_subcategory: string | null; volume: number | null; package_name?: string | null; package_id?: string; source_links?: WordLink[] }

function externalCandidates(payload: unknown): VolumeRow[] {
  const list = Array.isArray(payload) ? payload : payload && typeof payload === 'object' && 'words' in payload ? payload.words : null
  if (!Array.isArray(list)) throw new Error('Invalid external word feed')
  return list.flatMap(row => {
    const keyword = typeof row?.word === 'string' ? row.word.trim() : ''
    const category = row?.category
    if (!keyword || keyword.length > 100 || /[<>]|https?:\/\//i.test(keyword) || (category !== '应用' && category !== '游戏')) return []
    const sourceLinks: WordLink[] = Array.isArray(row.links) ? mergeWordLinks(
      row.links.filter((link: unknown) => link && typeof link === 'object'),
      row.links.filter((link: unknown): link is string => typeof link === 'string')
    ) : []
    if (!sourceLinks.length) return []
    return [{ keyword, content_category: category,
      content_subcategory: typeof row.subcategory === 'string' ? row.subcategory.trim().slice(0, 40) || null : null,
      volume: typeof row.volume === 'number' && Number.isFinite(row.volume) && row.volume >= 0 ? row.volume : null,
      package_name: typeof row.package === 'string' ? row.package.trim().slice(0, 100) || null : undefined,
      package_id: typeof row.packageId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(row.packageId) ? row.packageId : undefined,
      source_links: sourceLinks }]
  })
}

// GET /api/agent/reviewed-words（Bearer 密钥，和排名词同一套）：
//   不带参数：按系统首页「奇心 Agent 取词接口」的设置给词（agent-feed-settings.ts）——词库审核里能做的词、排名词或两种都给，
//     分类、搜索量上限、至少几条链接、用哪种链接、去掉哪些站点的链接、一次最多几个。
//   ?words=词1,词2（最多 100 个）：只查这几个词的链接，不管审核状态和分类、搜索量（奇心 Agent 给链接不够的词补链接用）；
//     用哪种链接、去掉哪些站点照设置。
export function createReviewedWordsHandler(deps: { getService: () => ReviewedWordsService; getKeys: () => (string | undefined)[]
  loadSources?: (service: ReviewedWordsService) => Promise<AgentFeedSourceRow[]>
  readSource?: (source: AgentFeedSourceRow) => Promise<unknown>
}) {
  return async function GET(request: Request) {
    const expected = deps.getKeys().map(key => (key ?? '').trim()).filter(key => key.length >= 24)
    if (expected.length === 0) return Response.json({ error: '取词密钥尚未配置' }, { status: 503, headers })
    const authorization = request.headers.get('authorization') ?? ''
    const actual = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : ''
    if (!expected.map(key => safeEqual(actual, key)).some(Boolean)) return Response.json({ error: '取词认证失败' }, { status: 401, headers })

    const url = new URL(request.url)
    const asked = (url.searchParams.get('words') ?? '').split(',').map(w => w.trim()).filter(w => w && w.length <= 100)
    try {
      const service = deps.getService()
      // 设置读不到（表里还没有）就用默认：审核能做的游戏、应用词，两种链接，至少 1 条。
      const saved = await service.from('app_settings').select('value').eq('key', AGENT_FEED_SETTINGS_KEY).limit(1)
      const settings = parseAgentFeedSettings(saved.error ? null : (saved.data?.[0] as { value?: unknown } | undefined)?.value)
      const savedRules = await service.from('app_settings').select('value').eq('key', SOURCE_RULES_KEY).limit(1)
      const rules = savedRules.error ? [] : parseSourceRules((savedRules.data?.[0] as { value?: unknown } | undefined)?.value)
      const limit = Math.min(settings.limit, Math.max(1, Number.parseInt(url.searchParams.get('limit') ?? '', 10) || settings.limit))
      // 保持原接口、指定词补链、混合来源优先级。只有审核词单一来源协商 v2。
      const rotate = !asked.length && url.searchParams.get('rotation') === '2'
      if (rotate && saved.error) throw Error('settings')
      const sources = asked.length ? [] : (deps.loadSources ? await deps.loadSources(service) : settings.sources).filter(source => source.enabled)
      const page = rotate && sources.length === 1 && sources[0].kind === 'reviewed'
        ? await rotationPage(service, url, settings, limit) : null
      let rows: VolumeRow[]
      if (page) rows = page.rows
      else if (asked.length) {
        const words = [...new Set(asked)].slice(0, 100)
        const parts = await Promise.all(chunks(words, BATCH).map(batch => service.from('keyword_volume')
          .select('keyword, content_category, content_subcategory, volume, package_name').in('keyword', batch)))
        if (parts.some(p => p.error)) throw new Error('keyword_volume')
        const known = new Map(parts.flatMap(p => (p.data ?? []) as VolumeRow[]).map(r => [r.keyword, r]))
        rows = words.map(word => known.get(word) ?? { keyword: word, content_category: null, content_subcategory: null, volume: null })
      } else {
        const want = limit * 3
        const externalSources = new Map<string, VolumeRow[]>()
        if (deps.readSource) {
          const readSource = deps.readSource
          const apiSources = sources.filter((source): source is AgentFeedSourceRow => source.kind === 'api' && 'endpoint' in source)
          await Promise.all(apiSources.map(async source => {
            try { externalSources.set(source.id, externalCandidates(await readSource(source))) }
            catch { console.warn('Agent word source read failed:', source.id) }
          }))
        }
        const candidates = await Promise.all(settings.categories.map(async category => {
          const categoryRows: VolumeRow[] = []
          const take = (list: VolumeRow[]) => { categoryRows.push(...list) }
          for (const source of sources) {
            if (source.kind === 'reviewed') {
              let q = service.from('keyword_volume')
                .select('keyword, content_category, content_subcategory, volume, package_name')
                .eq('review_status', 'ok')
                .eq('content_category', category)
              if (settings.maxVolume != null) q = q.lte('volume', settings.maxVolume)
              take(await readCandidates(q.order('review_at', { ascending: false, nullsFirst: false }).order('keyword', { ascending: true }), want))
            } else if (source.kind === 'ranked') {
              // 排名词：keyword_rank_pages 里已确认分类的游戏 / 应用词，搜索量高的先；审核为「有问题」的不给。
              let q = service.from('keyword_rank_pages')
                .select('keyword, content_category, content_subcategory, volume')
                .eq('content_category', category)
              if (settings.maxVolume != null) q = q.lte('volume', settings.maxVolume)
              const ranked = await readCandidates(q.order('volume', { ascending: false, nullsFirst: false }).order('keyword', { ascending: true }), want)
              const issue = new Set<string>()
              for (const group of chunks(chunks(ranked.map(row => row.keyword), BATCH), 8)) {
                const results = await Promise.all(group.map(batch => service.from('keyword_volume')
                  .select('keyword').in('keyword', batch).eq('review_status', 'issue')))
                for (const result of results) {
                  if (result.error) throw new Error('keyword_volume')
                  for (const row of (result.data ?? []) as { keyword: string }[]) issue.add(row.keyword)
                }
              }
              take(ranked.filter(x => !issue.has(x.keyword)))
            } else {
              const rows = (externalSources.get(source.id) ?? []).filter(row => row.content_category === category &&
                (settings.maxVolume == null || (row.volume != null && row.volume <= settings.maxVolume))).slice(0, want)
              const checks = await Promise.all(chunks(rows.map(row => row.keyword), BATCH).map(batch => service
                .from('keyword_volume').select('keyword').in('keyword', batch).eq('review_status', 'issue')))
              if (checks.some(result => result.error)) throw new Error('keyword_volume')
              const issue = new Set(checks.flatMap(result => (result.data ?? []) as { keyword: string }[]).map(row => row.keyword))
              take(rows.filter(row => !issue.has(row.keyword)))
            }
          }
          return categoryRows
        }))
        // Alternate categories so older Agent servers with a total cap still receive both.
        rows = Array.from({ length: Math.max(...candidates.map(list => list.length)) }, (_, i) =>
          candidates.flatMap(list => list[i] ? [list[i]] : [])
        ).flat()
      }
      const words: ReviewedWord[] = []
      const counts = { 游戏: 0, 应用: 0 }
      const seenWords = new Set<string>()
      const full = () => settings.categories.every(category => counts[category] >= limit)
      for (const batch of chunks(rows, BATCH)) {
        if (!asked.length && full()) break
        const pending = asked.length ? batch : batch.filter(row => counts[row.content_category as ReviewedWord['category']] < limit)
        if (!pending.length) continue
        const keywords = pending.map(r => r.keyword)
        const rankPages = new Map<string, unknown>()
        const articles = new Map<string, string[]>()
        const needPackageNames = pending.filter(row => row.package_name === undefined).map(row => row.keyword)
        const [ranked, raw, names] = await Promise.all([
          settings.rankLinks ? service.from('keyword_rank_pages').select('keyword, pages').in('keyword', keywords) : null,
          settings.articleLinks ? service.from('raw_keywords').select('keyword, source_url').in('keyword', keywords)
            .not('source_url', 'is', null).order('content_date', { ascending: false, nullsFirst: false }).limit(1000) : null,
          needPackageNames.length ? service.from('keyword_volume').select('keyword, package_name').in('keyword', needPackageNames) : null,
        ])
        if (page && (ranked?.error || raw?.error)) throw Error('rotation_links')
        // 排名页表读不到（还没建）不算错，只是少一种链接；竞品日收同理。
        for (const row of (!ranked || ranked.error ? [] : ranked.data ?? []) as { keyword: string; pages: unknown }[]) rankPages.set(row.keyword, row.pages)
        for (const row of (!raw || raw.error ? [] : raw.data ?? []) as { keyword: string; source_url: string | null }[]) {
          if (!row.source_url) continue
          const list = articles.get(row.keyword) ?? []
          list.push(row.source_url)
          articles.set(row.keyword, list)
        }
        if (names?.error) throw new Error('keyword_package_names')
        const packages = new Map(((names?.data ?? []) as { keyword: string; package_name: string | null }[]).map(row => [row.keyword, row.package_name]))
        for (const row of pending) {
          const category = row.content_category === '游戏' || row.content_category === '应用' ? row.content_category : null
          if (!asked.length && (!category || counts[category] >= limit || seenWords.has(row.keyword))) continue
          const links = mergeWordLinks(row.source_links ?? rankPages.get(row.keyword), row.source_links ? [] : articles.get(row.keyword) ?? [], 5, settings.blockedSites, settings.articleBlockedSites, rules, asked.length ? 0 : settings.minLinks)
          if (!links.length || (!asked.length && links.length < settings.minLinks)) continue
          const packageName = row.package_name ?? packages.get(row.keyword)
          words.push({ word: row.keyword, ...(packageName ? { package: packageName } : {}), ...(row.package_id ? { packageId: row.package_id } : {}), category: (category ?? '') as ReviewedWord['category'], subcategory: row.content_subcategory, volume: row.volume, links })
          if (!asked.length && category) {
            counts[category]++
            seenWords.add(row.keyword)
          }
          if (!asked.length && full()) break
        }
      }
      return Response.json({ words, total: words.length, ...page?.info }, { headers })
    } catch (error) {
      console.error('Reviewed words failed:', error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : 'read_failed')
      return Response.json({ error: '读取失败，请稍后再试' }, { status: 500, headers })
    }
  }
}
