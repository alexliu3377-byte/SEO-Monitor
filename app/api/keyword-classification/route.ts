import { NextResponse } from 'next/server'
import { revalidateTag, unstable_cache } from 'next/cache'
import {
  isKeywordPrimaryCategory,
  isRankingKeyword,
  isValidKeywordSubcategory,
} from '@/lib/keyword-classification'
import { REVIEW_STATUSES, type ReviewStatus } from '@/lib/word-review-status'
import { createClient, createServiceClient } from '@/lib/supabase-server'
import type { UserRole } from '@/lib/user-context'

// 词库审核（负责人 2026-12-03，原来的「词库补充」）：审核词能不能做、是什么类别。不再按站点补充。
// 待审核 → 「确认」＝能做（同时存大类、小类）；「标记问题」＝不能做，写原因；有问题的词有人再看，能做的「捞回」。
// 能做的游戏 / 应用词由 /api/agent/reviewed-words 交给奇心 Agent。

const SUMMARY_TAG = 'keyword-classification-summary'
// 分类卡片是全库的统计，只缓存这个汇总；列表每次照常查。
const getClassificationSummary = unstable_cache(async () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = createServiceClient() as any
  const { data, error } = await service.rpc('keyword_classification_summary')
  if (error) throw new Error(`Keyword summary failed: ${error.message}`)
  return data ?? []
}, ['keyword-classification-summary-v1'], { revalidate: 300, tags: [SUMMARY_TAG] })

async function requireActiveUser() {
  const auth = await createClient()
  const { data: { user } } = await auth.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: '请先登录' }, { status: 401 }) }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = createServiceClient() as any
  const { data: profile } = await service.from('user_profiles').select('role, is_active').eq('id', user.id).maybeSingle()
  if (!profile || profile.is_active === false) return { error: NextResponse.json({ error: '账号已停用或无权访问' }, { status: 403 }) }
  return { service, userId: user.id, role: profile.role as UserRole }
}

export async function GET(request: Request) {
  const access = await requireActiveUser()
  if ('error' in access) return access.error

  const { searchParams } = new URL(request.url)
  const page = Math.max(0, Number.parseInt(searchParams.get('page') || '0', 10) || 0)
  const pageSize = Math.min(100, Math.max(20, Number.parseInt(searchParams.get('pageSize') || '50', 10) || 50))
  const review = (REVIEW_STATUSES as readonly string[]).includes(searchParams.get('review') || '') ? searchParams.get('review') as ReviewStatus : 'pending'
  const linkedOnly = searchParams.get('linked') !== '0'
  const category = searchParams.get('category') || ''
  const subcategory = searchParams.get('subcategory') || ''
  const search = (searchParams.get('q') || '').trim().slice(0, 100)
  const maxVolume = searchParams.get('maxVolume')?.trim()
  if (maxVolume && (!/^\d+$/.test(maxVolume) || !Number.isSafeInteger(Number(maxVolume)) || Number(maxVolume) > 2147483647)) {
    return NextResponse.json({ error: '搜索量上限必须是有效的非负整数' }, { status: 400 })
  }

  let query = access.service.from('word_review_queue')
    .select('keyword, volume, content_category, content_subcategory, classification_status, review_status, review_note, review_at, link_count, package_name', { count: 'exact' })
    .eq('review_status', review)
  if (linkedOnly) query = query.gt('link_count', 0)
  if (category) {
    query = category === '待分类'
      ? query.eq('classification_status', 'pending')
      : query.eq('content_category', category)
  }
  if (subcategory) query = query.eq('content_subcategory', subcategory)
  if (maxVolume) query = query.lte('volume', Number(maxVolume))
  if (search) query = query.ilike('keyword', `%${search}%`)
  query = review === 'pending'
    ? query.order('volume', { ascending: false }).order('keyword', { ascending: true })
    : query.order('review_at', { ascending: false, nullsFirst: false }).order('keyword', { ascending: true })
  const from = page * pageSize

  try {
    const [{ data, count, error }, summary] = await Promise.all([
      query.range(from, from + pageSize - 1),
      getClassificationSummary(),
    ])
    if (error) {
      console.error('Word review load failed:', error.message)
      return NextResponse.json({ error: '词库审核资料读取失败' }, { status: 500 })
    }
    return NextResponse.json({ items: data ?? [], total: count ?? 0, summary })
  } catch (error) {
    console.error('Word review load failed:', error)
    return NextResponse.json({ error: '词库审核资料读取失败，请重试' }, { status: 500 })
  }
}

type Decision = { keyword: string; category: unknown; subcategory: unknown; packageName?: unknown }
// 确认＝能做：分类要有效（小类可以不选）。返回错误文字，或 null。
function classificationError(keyword: string, category: unknown, subcategory: unknown): string | null {
  if (!isKeywordPrimaryCategory(category)) return `「${keyword}」请先选一级分类`
  if (category === '排行榜' && !isRankingKeyword(keyword)) return `「${keyword}」：只有包含排行榜、榜单、前10、前十、前20、前二十、十大或10大的关键词才能设为排行榜`
  const sub = typeof subcategory === 'string' ? subcategory.trim() : ''
  if (sub && !isValidKeywordSubcategory(category, sub)) return `「${keyword}」的二级分类无效`
  return null
}

export async function PATCH(request: Request) {
  const access = await requireActiveUser()
  if ('error' in access) return access.error
  const body = await request.json().catch(() => null) as {
    action?: unknown
    items?: unknown
    keywords?: unknown
    note?: unknown
  } | null
  const service = access.service
  const now = new Date().toISOString()

  if (body?.action === 'review') {
    if (!Array.isArray(body.items) || body.items.length < 1 || body.items.length > 100) {
      return NextResponse.json({ error: '单次请选择 1～100 个关键词' }, { status: 400 })
    }
    const keywords = new Set<string>()
    const items = []
    for (const item of body.items) {
      const keyword = typeof item?.keyword === 'string' ? item.keyword.trim() : ''
      if (!keyword || keywords.has(keyword) || (item.decision !== 'ok' && item.decision !== 'issue')) {
        return NextResponse.json({ error: '审核结果无效或关键词重复' }, { status: 400 })
      }
      keywords.add(keyword)
      if (item.decision === 'ok') {
        const problem = classificationError(keyword, item.category, item.subcategory)
        if (problem) return NextResponse.json({ error: problem }, { status: 400 })
      }
      items.push({ keyword, decision: item.decision, category: item.category,
        package_name: typeof item.packageName === 'string' ? item.packageName.trim().slice(0, 100) : null,
        subcategory: typeof item.subcategory === 'string' ? item.subcategory.trim() : null })
    }
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : ''
    const { error } = await service.rpc('submit_pending_word_review', {
      p_items: items, p_note: note, p_user_id: access.userId,
    })
    if (error?.code === '40001') return NextResponse.json({ error: '部分关键词已被处理，请重新查询后提交' }, { status: 409 })
    if (error) {
      console.error('Batch word review failed:', error.message)
      return NextResponse.json({ error: '审核提交失败，请重试' }, { status: 500 })
    }
    revalidateTag(SUMMARY_TAG, { expire: 0 })
    return NextResponse.json({ ok: true, updated: items.length })
  }

  // 确认（能做），可以一次多个：每个词带着页面上选的大类、小类。
  if (body?.action === 'approve') {
    const items = (Array.isArray(body.items) ? body.items : [])
      .filter((x): x is Decision => Boolean(x) && typeof (x as Decision).keyword === 'string')
      .map(x => ({ ...x, keyword: x.keyword.trim() }))
      .filter(x => x.keyword)
    if (items.length === 0) return NextResponse.json({ error: '请先选择关键词' }, { status: 400 })
    if (items.length > 100) return NextResponse.json({ error: '单次最多处理 100 个关键词' }, { status: 400 })
    for (const item of items) {
      const problem = classificationError(item.keyword, item.category, item.subcategory)
      if (problem) return NextResponse.json({ error: problem }, { status: 400 })
    }
    const results = await Promise.all(items.map(item => {
      const sub = typeof item.subcategory === 'string' ? item.subcategory.trim() : ''
      return service.from('keyword_volume').update({
        content_category: item.category,
        content_subcategory: sub || null,
        classification_status: 'confirmed',
        classification_source: 'manual',
        classification_confidence: 1,
        classification_reason: '人工审核',
        ...(typeof item.packageName === 'string' ? { package_name: item.packageName.trim().slice(0, 100) || null } : {}),
        reviewed_at: now,
        review_status: 'ok',
        review_note: null,
        review_by: access.userId,
        review_at: now,
      }).eq('keyword', item.keyword)
    }))
    if (results.some((r: { error: unknown }) => r.error)) return NextResponse.json({ error: '确认失败，请重试' }, { status: 500 })
    revalidateTag(SUMMARY_TAG, { expire: 0 })
    return NextResponse.json({ ok: true, updated: items.length })
  }

  // 标记问题（不能做），可以一次多个，写同一个原因。
  if (body?.action === 'issue') {
    const keywords = Array.isArray(body.keywords)
      ? Array.from(new Set(body.keywords.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean)))
      : []
    if (keywords.length === 0) return NextResponse.json({ error: '请先选择关键词' }, { status: 400 })
    if (keywords.length > 100) return NextResponse.json({ error: '单次最多处理 100 个关键词' }, { status: 400 })
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 200) : ''
    const { error } = await service.from('keyword_volume').update({
      review_status: 'issue',
      review_note: note || '审核标记有问题',
      review_by: access.userId,
      review_at: now,
    }).in('keyword', keywords)
    if (error) return NextResponse.json({ error: '标记问题失败' }, { status: 500 })
    return NextResponse.json({ ok: true, updated: keywords.length })
  }

  return NextResponse.json({ error: '不支持的操作' }, { status: 400 })
}

// 永久删除（只有超管、只对「有问题」的词）：加进排除名单，以后抓取也不再入库。
export async function DELETE(request: Request) {
  const access = await requireActiveUser()
  if ('error' in access) return access.error
  if (access.role !== 'super') return NextResponse.json({ error: '仅超管可以删除词库资料' }, { status: 403 })

  const body = await request.json().catch(() => null) as { keyword?: unknown } | null
  const keyword = typeof body?.keyword === 'string' ? body.keyword.trim() : ''
  if (!keyword) return NextResponse.json({ error: '关键词无效' }, { status: 400 })

  const { data: current } = await access.service.from('keyword_volume')
    .select('review_status').eq('keyword', keyword).maybeSingle()
  if (!current || current.review_status !== 'issue') {
    return NextResponse.json({ error: '请先把关键词标记为有问题，再由超管删除' }, { status: 400 })
  }

  const { error } = await access.service.rpc('exclude_keyword_volume', {
    p_keyword: keyword,
    p_user_id: access.userId,
  })
  if (error) {
    console.error('Keyword exclusion failed:', error.message)
    return NextResponse.json({ error: '删除词库资料失败' }, { status: 500 })
  }
  revalidateTag(SUMMARY_TAG, { expire: 0 })
  return NextResponse.json({ ok: true })
}
