import type { AgentFeedSettings } from './agent-feed-settings'

export type RotationRow = {
  keyword: string; content_category: string | null; content_subcategory: string | null
  volume: number | null; package_name?: string | null; stamp?: string
}
type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{
  data: { rows: RotationRow[]; edge: string | null } | null; error: unknown
}> }
type Cursor = { lane: string; kind: string; pos: string; boundary: string | null; after: string | null }
const number = (s: unknown) => typeof s === 'string' && /^\d{1,20}$/.test(s)
const key = (s: unknown) => s === null || (typeof s === 'string' && s.length <= 512)

export async function rotationPage(service: unknown, url: URL, settings: AgentFeedSettings, limit: number) {
  const params = url.searchParams
  const lane = params.get('lane') || ''
  const kind = params.get('kind') || ''
  const category = kind === 'game' ? '游戏' : '应用'
  if (!['history','fresh','withdraw'].includes(lane) || !['game','app'].includes(kind)) throw Error('rotation_mode')
  const token = params.get('cursor')
  let c: Cursor = { lane, kind, pos: '0', boundary: null, after: null }
  if (lane === 'history' && !token && params.has('start')) {
    const initial = params.get('start')!
    if (!number(initial)) throw Error('rotation_start')
    c.pos = initial
  }
  if (token) {
    if (token.length > 6144) throw Error('rotation_cursor')
    c = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'))
    if (c.kind !== kind || c.lane !== lane || !number(c.pos) || !key(c.after) || !key(c.boundary) ||
      (lane !== 'history' && c.boundary != null && !number(c.boundary))) throw Error('rotation_cursor')
  }
  const disabled = lane !== 'withdraw' && !settings.categories.includes(category)
  const size = Math.min(lane === 'withdraw' ? 500 : limit, Math.max(1, Math.min(500, Number(params.get('size')) || 500)))
  const { data, error } = disabled ? { data: { rows: [], edge: null }, error: null } :
    await (service as Rpc).rpc('agent_rotation_page', {
      lane, category, enabled_categories: settings.categories, volume_limit: settings.maxVolume,
      pos: c.pos, boundary: c.boundary, after_key: c.after, page_size: size,
    })
  if (error || !data || !Array.isArray(data.rows) || !key(data.edge) ||
    (!disabled && lane !== 'history' && !number(data.edge))) throw Error('rotation_read')
  const more = data.rows.length > size
  const page = data.rows.slice(0, size)
  const last = page.at(-1)
  // 用最后扫描行推进，包括链接不合格的行，绝不跨过尚未处理的候选。
  const next: Cursor | null = more && last ?
    { lane, kind, pos: last.stamp ?? c.pos, boundary: data.edge, after: last.keyword } :
    (lane === 'history' ? null : { lane, kind, pos: data.edge || '0', boundary: null, after: null })
  return {
    rows: lane === 'withdraw' ? [] : page,
    info: { rotation: 2, position: next?.pos ?? '0', kind, lane, limit, disabled, scanned: page.length,
      revoked: lane === 'withdraw' ? page.map(r => r.keyword) : [],
      cursor: disabled ? token : next ? Buffer.from(JSON.stringify(next)).toString('base64url') : null, more },
  }
}
