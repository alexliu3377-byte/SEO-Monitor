import { NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase-server'
import { AGENT_FEED_SETTINGS_KEY, cleanAgentFeedSettings, parseAgentFeedSettings } from '@/lib/agent-feed-settings'

export const dynamic = 'force-dynamic'

// 系统首页「奇心 Agent 取词接口」的设置（负责人 2026-12-03）：只有 super / admin 能看能改。
// 存在 app_settings（key = agent_word_feed），/api/agent/reviewed-words 每次按它给词。
async function requireAdmin() {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return { status: 401 as const, service: null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = createServiceClient() as any
  const { data: profile } = await service.from('user_profiles').select('role').eq('id', user.id).maybeSingle()
  if (!['super', 'admin'].includes(profile?.role)) return { status: 403 as const, service: null }
  return { status: 200 as const, service }
}

export async function GET() {
  const auth = await requireAdmin()
  if (!auth.service) return NextResponse.json({ error: auth.status === 401 ? '请先登录' : '只有管理员能设置' }, { status: auth.status })
  const { data, error } = await auth.service.from('app_settings').select('value, updated_at').eq('key', AGENT_FEED_SETTINGS_KEY).maybeSingle()
  if (error) return NextResponse.json({ error: '读取设置失败' }, { status: 500 })
  return NextResponse.json({ settings: parseAgentFeedSettings(data?.value ?? null), updated_at: data?.updated_at ?? null })
}

export async function POST(req: Request) {
  const auth = await requireAdmin()
  if (!auth.service) return NextResponse.json({ error: auth.status === 401 ? '请先登录' : '只有管理员能设置' }, { status: auth.status })
  const body = await req.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: '设置格式不对' }, { status: 400 })
  const settings = cleanAgentFeedSettings(body)
  const updated_at = new Date().toISOString()
  const { error } = await auth.service.from('app_settings').upsert({ key: AGENT_FEED_SETTINGS_KEY, value: JSON.stringify(settings), updated_at }, { onConflict: 'key' })
  if (error) return NextResponse.json({ error: '保存失败' }, { status: 500 })
  return NextResponse.json({ settings, updated_at })
}
