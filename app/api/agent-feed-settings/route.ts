import { NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase-server'
import { AGENT_FEED_SETTINGS_KEY, cleanAgentFeedSettings, parseAgentFeedSettings } from '@/lib/agent-feed-settings'

import { publicFeedSource, type AgentFeedSourceRow } from '@/lib/agent-feed-sources'

export const dynamic = 'force-dynamic'

// 系统首页「奇心 Agent 取词接口」的设置（负责人 2026-12-03）：只有超管（super）能看能改。
// 存在 app_settings（key = agent_word_feed），/api/agent/reviewed-words 每次按它给词。
async function requireSuper() {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return { status: 401 as const, service: null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = createServiceClient() as any
  const { data: profile } = await service.from('user_profiles').select('role').eq('id', user.id).maybeSingle()
  if (profile?.role !== 'super') return { status: 403 as const, service: null }
  return { status: 200 as const, service }
}

export async function GET() {
  const auth = await requireSuper()
  if (!auth.service) return NextResponse.json({ error: auth.status === 401 ? '请先登录' : '只有超管能设置' }, { status: auth.status })
  const [settings, sources] = await Promise.all([
    auth.service.from('app_settings').select('value, updated_at').eq('key', AGENT_FEED_SETTINGS_KEY).maybeSingle(),
    auth.service.from('agent_word_sources').select('id,name,kind,enabled').order('priority', { ascending: true }).order('id', { ascending: true }),
  ])
  if (settings.error || sources.error) return NextResponse.json({ error: '读取设置失败' }, { status: 500 })
  return NextResponse.json({ settings: { ...parseAgentFeedSettings(settings.data?.value ?? null),
    sources: ((sources.data ?? []) as AgentFeedSourceRow[]).map(publicFeedSource) }, updated_at: settings.data?.updated_at ?? null })
}

export async function POST(req: Request) {
  const auth = await requireSuper()
  if (!auth.service) return NextResponse.json({ error: auth.status === 401 ? '请先登录' : '只有超管能设置' }, { status: auth.status })
  const body = await req.json().catch(() => null) as Record<string, unknown> | null
  if (!body || typeof body !== 'object') return NextResponse.json({ error: '设置格式不对' }, { status: 400 })
  const settings = cleanAgentFeedSettings(body)
  const updated_at = new Date().toISOString()
  const sources = body.sources === undefined ? null : body.sources
  if (sources !== null && (!Array.isArray(sources) || sources.some(row =>
    typeof row?.id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(row.id) || typeof row.enabled !== 'boolean') ||
    new Set(sources.map(row => row.id)).size !== sources.length)) {
    return NextResponse.json({ error: '取词来源格式不对' }, { status: 400 })
  }
  const { error } = await auth.service.rpc('save_agent_word_feed', {
    p_settings: settings, p_sources: sources?.map(row => ({ id: row.id, enabled: row.enabled })) ?? null, p_updated_at: updated_at,
  })
  if (error?.code === '40001') return NextResponse.json({ error: '来源名单已变更，请刷新页面后再保存' }, { status: 409 })
  if (error) return NextResponse.json({ error: '保存失败' }, { status: 500 })
  return GET()
}
