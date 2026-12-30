import { NextResponse } from 'next/server'
import { requireSuper } from '@/lib/require-super'
import { cleanRules, parseSourceRules, SOURCE_RULES_KEY } from '@/lib/source-rules'

export const dynamic = 'force-dynamic'

// 系统首页「链接过滤规则」：只有超管能看能改。
const denied = (status: number) => NextResponse.json({ error: status === 401 ? '请先登录' : '只有超管能设置' }, { status })

export async function GET() {
  const auth = await requireSuper()
  if (!auth.service) return denied(auth.status)
  const { data, error } = await auth.service.from('app_settings').select('value, updated_at').eq('key', SOURCE_RULES_KEY).maybeSingle()
  if (error) return NextResponse.json({ error: '读取规则失败' }, { status: 500 })
  return NextResponse.json({ rules: parseSourceRules(data?.value ?? null), updated_at: data?.updated_at ?? null })
}

export async function POST(req: Request) {
  const auth = await requireSuper()
  if (!auth.service) return denied(auth.status)
  const body = await req.json().catch(() => null) as { rules?: unknown; updated_at?: unknown } | null
  const { rules, errors } = cleanRules(body?.rules)
  if (errors.length) return NextResponse.json({ error: errors.slice(0, 3).join('；') }, { status: 400 })
  const row = { value: JSON.stringify({ rules }), updated_at: new Date().toISOString() }
  // 带着打开时的保存时间来存：别人刚改过就不覆盖。
  const table = auth.service.from('app_settings')
  const { data, error } = typeof body?.updated_at === 'string'
    ? await table.update(row).eq('key', SOURCE_RULES_KEY).eq('updated_at', body.updated_at).select('key')
    : await table.insert({ key: SOURCE_RULES_KEY, ...row }).select('key')
  if (error?.code === '23505' || (!error && !data?.length)) return NextResponse.json({ error: '规则刚被别人改过，请刷新页面再改' }, { status: 409 })
  if (error) return NextResponse.json({ error: '保存失败' }, { status: 500 })
  return NextResponse.json({ rules, updated_at: row.updated_at })
}
