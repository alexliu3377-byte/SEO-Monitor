// 奇心 Agent 的链接过滤规则（负责人 2026-12-30）：在系统首页「奇心 Agent 取词接口」里管理，Agent 从 /api/agent/source-rules 同步后执行。
// 三种写法：域名（含子域名）、路径（域名＋路径开头）、正则（对完整网址）。
// 两种处理：block 不打开；check 打开后核对平台，页面写明是手机版才用。
// 存在 app_settings 表，key = agent_source_rules，和原来的「不要的站点」分开存，互不影响。
// 匹配做法和 Agent 仓 workbench/url-rules.mjs 一致，两边用同一份样例 tests/source-rules-cases.json 核对：改一边，另一边一起改。
export const SOURCE_RULES_KEY = 'agent_source_rules'
export const RULE_TYPES = ['domain', 'path', 'regex'] as const
export const RULE_ACTIONS = ['block', 'check'] as const
export const RULE_TYPE_LABELS: Record<RuleType, string> = { domain: '域名', path: '路径', regex: '正则' }
export const RULE_ACTION_LABELS: Record<RuleAction, string> = { block: '不打开', check: '核对平台' }
export type RuleType = typeof RULE_TYPES[number]
export type RuleAction = typeof RULE_ACTIONS[number]
export type SourceRule = { id: string; on: boolean; type: RuleType; value: string; action: RuleAction; note: string }

const MAX_RULES = 300
const MAX_URL = 500
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/
const belongs = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`)
const parse = (raw: string) => {
  const text = raw.trim()
  try { return new URL(/^[a-z]+:\/\//i.test(text) ? text : `http://${text}`) } catch { return null }
}
const pathOf = (url: URL) => { try { return decodeURI(url.pathname).toLowerCase() } catch { return url.pathname.toLowerCase() } }

// 正则只收不会把程序拖住的写法：不许整组重复（(a+)+ 这类）、反向引用、前后查找，不限长度的重复最多 2 处。
export function regexIssue(source: string): string | null {
  if (!source || source.length > 200) return '正则要填，最多 200 个字符'
  try { new RegExp(source, 'i') } catch { return '正则写法不对' }
  const plain = source.replace(/\\[\s\S]/g, m => /\\[1-9k]/.test(m) ? '\u0001' : 'x').replace(/\[[^\]]*\]/g, 'x')
  if (plain.includes('\u0001')) return '正则不支持反向引用'
  if (/\(\?(?:[=!]|<[=!])/.test(plain)) return '正则不支持前后查找'
  if (/\)(?:[*+]|\{)/.test(plain)) return '正则不能重复一整个括号，请改用简单写法'
  const open = (plain.match(/[*+]/g) ?? []).length +
    [...plain.matchAll(/\{(\d+)(,?)(\d*)\}/g)].filter(m => (m[2] && !m[3]) || Number(m[3] || m[1]) > 20).length
  return open > 2 ? '正则里不限长度的重复最多 2 处' : null
}

// 一条规则整理成标准写法；写错的返回原因。
export function cleanRule(input: unknown): { rule: SourceRule } | { error: string } {
  const x = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const type = RULE_TYPES.find(t => t === x.type)
  const action = RULE_ACTIONS.find(a => a === x.action)
  if (!type || !action) return { error: '类型或处理方式不对' }
  let value = typeof x.value === 'string' ? x.value.trim() : ''
  if (!value) return { error: '内容没填' }
  if (type === 'regex') {
    const issue = regexIssue(value)
    if (issue) return { error: issue }
  } else {
    const url = value.length <= 300 ? parse(value) : null
    const host = url?.hostname.toLowerCase().replace(/^www\./, '').replace(/\.$/, '') ?? ''
    if (!url || !HOST.test(host)) return { error: '域名写法不对' }
    if (/(?:^|\.)baidu\.com$/.test(host)) return { error: '百度域名不能过滤，Agent 要靠它搜索' }
    const path = pathOf(url)
    if (type === 'domain' && (path !== '/' || url.search)) return { error: '域名里带了路径，请把类型改成「路径」' }
    if (type === 'path' && (path === '/' || url.search || url.hash)) return { error: '路径要写成 a.com/目录/，不带问号后面的内容' }
    value = type === 'domain' ? host : host + path
  }
  const id = typeof x.id === 'string' && /^[a-z0-9-]{1,40}$/i.test(x.id) ? x.id : ''
  return { rule: { id, on: x.on === true, type, value, action, note: typeof x.note === 'string' ? x.note.trim().slice(0, 100) : '' } }
}

// 整份规则；errors 写明第几条错在哪里。保存时有错就不存，读取和执行时跳过写错的。
export function cleanRules(input: unknown): { rules: SourceRule[]; errors: string[] } {
  const rules: SourceRule[] = [], errors: string[] = []
  const seen = new Set<string>(), ids = new Set<string>()
  if (!Array.isArray(input)) return { rules, errors: ['规则格式不对'] }
  if (input.length > MAX_RULES) errors.push(`规则最多 ${MAX_RULES} 条`)
  input.slice(0, MAX_RULES).forEach((row, i) => {
    const r = cleanRule(row)
    if ('error' in r) { errors.push(`第 ${i + 1} 条：${r.error}`); return }
    const key = `${r.rule.type}|${r.rule.value}`
    if (seen.has(key)) { errors.push(`第 ${i + 1} 条：和前面的重复`); return }
    seen.add(key)
    let id = r.rule.id, n = i + 1
    while (!id || ids.has(id)) id = `r${n++}`
    ids.add(id)
    rules.push({ ...r.rule, id })
  })
  return { rules, errors }
}

export function ruleMatches(rule: SourceRule, raw: string): boolean {
  const url = parse(raw)
  if (!url || !/^https?:$/.test(url.protocol)) return false
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (rule.type === 'domain') return belongs(host, rule.value)
  if (rule.type === 'path') {
    const at = rule.value.indexOf('/'), path = pathOf(url), want = rule.value.slice(at)
    if (!belongs(host, rule.value.slice(0, at))) return false
    return want.endsWith('/') ? path.startsWith(want) || `${path}/` === want
      : path === want || (path.startsWith(want) && /[/.]/.test(path[want.length]))
  }
  try { return new RegExp(rule.value, 'i').test(url.href.slice(0, MAX_URL)) } catch { return false }
}

// 这个网址该怎么处理：只看启用的规则，「不打开」优先于「核对平台」。
export function ruleFor(url: string, rules: SourceRule[]): SourceRule | null {
  const hits = rules.filter(r => r.on && ruleMatches(r, url))
  return hits.find(r => r.action === 'block') ?? hits[0] ?? null
}

// 负责人 2026-12-30 确认的电脑版名单：第一次打开时列出来，全部停用，要用哪条自己勾。
export const SUGGESTED_RULES: SourceRule[] = ([
  ['regex', '^https?://([a-z0-9-]+\\.)?downza\\.cn/soft/\\d{1,6}\\.html', 'check', '下载之家：编号 1～6 位多是电脑版，核对页面平台'],
  ['path', 'downza.cn/mac/', 'block', '下载之家：苹果电脑软件'],
  ['path', 'downza.cn/baike-soft/', 'block', '下载之家：电脑软件百科'],
  ['path', 'diyiyou.com/pcsoft/', 'block', '第一手游网：电脑软件'],
  ['path', 'greenxf.com/mac/', 'block', '绿色先锋：苹果电脑软件'],
  ['path', '52pk.com/pc/', 'block', '52PK：电脑游戏'],
  ['domain', 'pc.52pk.com', 'block', '52PK：电脑游戏'],
  ['domain', 'soft.3dmgame.com', 'block', '3DM：电脑软件'],
  ['domain', 'soft.ali213.net', 'block', '游侠：电脑软件'],
] as [RuleType, string, RuleAction, string][]).map(([type, value, action, note], i) => ({ id: `pc-${i + 1}`, on: false, type, value, action, note }))

// app_settings 里存的内容（JSON 字符串或对象）。没存过就给建议名单（全部停用）。
export function parseSourceRules(value: unknown): SourceRule[] {
  if (value == null) return SUGGESTED_RULES.map(r => ({ ...r }))
  let raw = value
  if (typeof raw === 'string') { try { raw = JSON.parse(raw) } catch { return [] } }
  return cleanRules((raw as { rules?: unknown } | null)?.rules).rules
}
