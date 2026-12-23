// 奇心 Agent 取词接口的设置（负责人 2026-12-03）：Agent 那边只认标准格式的接口，给哪些词、搜索量上限、至少几条链接、
// 去掉哪些站点的链接，都在这里（系统首页「奇心 Agent 取词接口」）调。存在 app_settings 表，key = agent_word_feed（JSON）。
// 页面和接口都用，不能引用服务端模块。
export const AGENT_FEED_SETTINGS_KEY = 'agent_word_feed'

export const AGENT_FEED_WORDS = ['reviewed', 'ranked', 'both'] as const
export type AgentFeedWords = typeof AGENT_FEED_WORDS[number]
export const AGENT_FEED_WORDS_LABELS: Record<AgentFeedWords, string> = {
  reviewed: '词库审核里能做的词',
  ranked: '排名词（竞品下载站在百度有排名的词，审核为有问题的不给）',
  both: '两种都给（审核能做的在前）',
}
export const AGENT_FEED_BUILTIN_SOURCES = ['reviewed', 'ranked'] as const
export type AgentFeedSource = { id: string; name: string; kind: typeof AGENT_FEED_BUILTIN_SOURCES[number] | 'api'; enabled: boolean }

function builtinSources(words: AgentFeedWords): AgentFeedSource[] {
  return AGENT_FEED_BUILTIN_SOURCES.map(id => ({ id, name: AGENT_FEED_WORDS_LABELS[id], kind: id, enabled: words === 'both' || words === id }))
}

function cleanSources(value: unknown, words: AgentFeedWords): AgentFeedSource[] {
  if (!Array.isArray(value)) return builtinSources(words)
  const rows: AgentFeedSource[] = []
  for (const row of value) {
    if ((row?.id !== 'reviewed' && row?.id !== 'ranked') || rows.some(source => source.id === row.id)) continue
    const id: 'reviewed' | 'ranked' = row.id
    rows.push({ id, name: AGENT_FEED_WORDS_LABELS[id], kind: id, enabled: row.enabled === true })
  }
  for (const id of AGENT_FEED_BUILTIN_SOURCES) {
    if (!rows.some(source => source.id === id)) rows.push({ id, name: AGENT_FEED_WORDS_LABELS[id], kind: id, enabled: false })
  }
  return rows
}

export const AGENT_FEED_CATEGORIES = ['游戏', '应用'] as const
export type AgentFeedCategory = typeof AGENT_FEED_CATEGORIES[number]

export type AgentFeedSettings = {
  words: AgentFeedWords
  sources: AgentFeedSource[]
  categories: AgentFeedCategory[]
  maxVolume: number | null // 搜索量上限，null 不限
  minLinks: number // 至少几条链接（1～5），不够的词不给
  rankLinks: boolean // 链接用排名词的页面
  articleLinks: boolean // 链接用竞品日收的文章页
  blockedSites: string[] // 这些站点的链接不给（填域名，子域名也算）
  // 竞品日收（昨日新增）的文章页里不要的站点（负责人 2026-12-07：怕某个站被 K，不用它的资料）；只管文章页，排名页不受影响。
  articleBlockedSites: string[]
  limit: number // 每类一次最多给几个词：任意正整数，默认 1000，上限由管理员配置、不夹死（负责人 2026-12-23）
}

export const AGENT_FEED_DEFAULTS: AgentFeedSettings = {
  words: 'reviewed',
  sources: builtinSources('reviewed'),
  categories: ['游戏', '应用'],
  maxVolume: null,
  minLinks: 1,
  rankLinks: true,
  articleLinks: true,
  blockedSites: [],
  articleBlockedSites: [],
  limit: 1000,
}

const intIn = (value: unknown, min: number, max: number): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.floor(n))) : null
}
// 正整数，不夹上限（给「每类上限」用：管理员配多少就是多少；取词接口靠分页读候选保护数据库）。
const posInt = (value: unknown): number | null => {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN
  return Number.isFinite(n) ? Math.max(1, Math.floor(n)) : null
}

// 站点写法放宽：https://www.a.com/x、www.a.com、a.com 都认成 a.com。
export function siteHost(raw: string): string | null {
  const text = raw.trim().toLowerCase()
  if (!text) return null
  let host = text
  try { host = new URL(/^[a-z]+:\/\//.test(text) ? text : `http://${text}`).hostname } catch { return null }
  host = host.replace(/^www\./, '').replace(/\.$/, '')
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null
}

export function cleanAgentFeedSettings(input: unknown): AgentFeedSettings {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const d = AGENT_FEED_DEFAULTS
  const words = AGENT_FEED_WORDS.includes(o.words as AgentFeedWords) ? o.words as AgentFeedWords : d.words
  const categories = Array.isArray(o.categories) ? AGENT_FEED_CATEGORIES.filter(c => (o.categories as unknown[]).includes(c)) : d.categories
  const siteList = (v: unknown): unknown[] => Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\s,，、]+/) : []
  const hosts = (v: unknown) => [...new Set(siteList(v).map(s => siteHost(String(s))).filter((s): s is string => Boolean(s)))].slice(0, 500)
  const rankLinks = typeof o.rankLinks === 'boolean' ? o.rankLinks : d.rankLinks
  const articleLinks = typeof o.articleLinks === 'boolean' ? o.articleLinks : d.articleLinks
  return {
    words,
    sources: cleanSources(o.sources, words),
    categories: categories.length ? categories : d.categories,
    maxVolume: o.maxVolume === null || o.maxVolume === '' ? null : intIn(o.maxVolume, 1, 100_000_000) ?? d.maxVolume,
    minLinks: intIn(o.minLinks, 1, 5) ?? d.minLinks,
    // 两种链接都关就等于一个词都给不出去，当成都开。
    rankLinks: rankLinks || !articleLinks,
    articleLinks: articleLinks || !rankLinks,
    blockedSites: hosts(o.blockedSites),
    articleBlockedSites: hosts(o.articleBlockedSites),
    limit: posInt(o.limit) ?? d.limit,
  }
}

export function parseAgentFeedSettings(value: unknown): AgentFeedSettings {
  if (typeof value !== 'string' || !value.trim()) return cleanAgentFeedSettings(value)
  try { return cleanAgentFeedSettings(JSON.parse(value)) } catch { return { ...AGENT_FEED_DEFAULTS } }
}

export function isBlockedHost(host: string, blocked: string[]): boolean {
  const h = host.toLowerCase().replace(/^www\./, '')
  return blocked.some(b => h === b || h.endsWith(`.${b}`))
}
