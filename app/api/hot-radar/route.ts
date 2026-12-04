import { NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase-server'
import { hotRadarSections, selectHotRadarSections, type HotRadarPayload } from '@/lib/hot-radar'
import { groupHotRadarFilterHash } from '@/lib/group-hot-radar-cache'
import { adminRadarScopeIsSafe } from '@/lib/admin-radar-scope'
import { canAccessTaskGroup } from '@/lib/task-group-access'
import type { UserRole } from '@/lib/user-context'

export const maxDuration = 60

function selectSectionsForRole(
  payload: HotRadarPayload,
  sections: readonly (keyof HotRadarPayload)[],
  role: UserRole,
  filters: { hasRankDomains: boolean; hasNewDomains: boolean } = { hasRankDomains: true, hasNewDomains: true },
) {
  const selected = selectHotRadarSections(payload, sections) as Partial<HotRadarPayload>
  // Group caches intentionally reuse the fleet-wide volume-rise candidates.
  // They are useful to super/normal users, but cannot be returned to an
  // assigned admin because each item embeds fleet site/rank evidence.
  if (role === 'admin') {
    if (sections.includes('volumeRisingWords')) selected.volumeRisingWords = []
    if (!filters.hasNewDomains && sections.includes('newWords')) selected.newWords = []
    if (!filters.hasRankDomains) {
      if (sections.includes('rankWords')) selected.rankWords = []
      if (sections.includes('streakWords')) selected.streakWords = []
    }
  }
  return selected
}

export async function GET(req: Request) {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const params = new URL(req.url).searchParams
  const groupId = params.get('groupId')?.trim()
  if (groupId && !/^[0-9a-f-]{36}$/i.test(groupId)) {
    return NextResponse.json({ error: 'Invalid task group' }, { status: 400 })
  }
  const sections = hotRadarSections(params.get('sections'))
  const payloadColumns = sections.map(section => `${section}:payload->${section}`).join(',')
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = createServiceClient() as any
  try {
    const { data: profile, error: profileError } = await db.from('user_profiles').select('role').eq('id',user.id).single()
    if (profileError || !profile) throw profileError ?? new Error('Profile not found')
    if (!groupId && profile.role === 'admin') {
      return NextResponse.json({ error: '管理员必须在授权分组内查看热词资料' }, { status: 403 })
    }
    // Cache hits inspect the tiny global version, not its entire JSON payload.
    const { data: global, error: globalError } = await db.from('hot_radar_cache')
      .select('computed_at,section_updated_at,failed_sections,source_data_date,source_complete,source_warnings').eq('id','latest').maybeSingle()
    if (globalError) throw globalError
    if (!global) return NextResponse.json({ error: '热词资料尚未生成，请稍后重试' }, { status: 503 })
    const sourceMeta = { sourceDataDate: global.source_data_date,sourceComplete: global.source_complete,sourceWarnings: global.source_warnings ?? [] }

    if (groupId) {
      const { data: group, error: groupError } = await db.from('task_groups').select('rank_domains,new_domains').eq('id',groupId).maybeSingle()
      if (groupError) throw groupError
      if (!group) return NextResponse.json({ error: 'Task group not found' }, { status: 404 })
      if (!await canAccessTaskGroup(db,user.id,profile.role as UserRole,groupId)) {
        return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      }
      if (profile.role === 'admin' && !await adminRadarScopeIsSafe(db, user.id, {
        rankDomains: group.rank_domains,
        newDomains: group.new_domains,
      })) {
        return NextResponse.json({ error: '该分组没有可安全隔离的热词站点范围' }, { status: 403 })
      }
      const filterHash = groupHotRadarFilterHash({ rankDomains: group.rank_domains ?? [], newDomains: group.new_domains ?? [] })
      const groupFilters = {
        hasRankDomains: Boolean(group.rank_domains?.some((domain: string) => domain.trim())),
        hasNewDomains: Boolean(group.new_domains?.some((domain: string) => domain.trim())),
      }
      const { data: cached, error } = await db.from('group_hot_radar_cache')
        .select(`filter_hash,source_computed_at,computed_at,section_updated_at,${payloadColumns}`).eq('group_id',groupId).maybeSingle()
      if (error) throw error
      if (cached && cached.filter_hash === filterHash) {
        return NextResponse.json({
          ...selectSectionsForRole(cached as HotRadarPayload, sections, profile.role as UserRole, groupFilters),
          cache: { ...sourceMeta,computedAt: cached.computed_at, stale: cached.source_computed_at !== global.computed_at,
            sectionUpdatedAt: cached.section_updated_at, failedSections: (global.failed_sections ?? []).filter((section: string) => !(group.rank_domains?.length || group.new_domains?.length) || section === 'volumeRisingWords') },
        })
      }
      return NextResponse.json({ error: '分组热词资料尚未生成，请稍后重试' }, { status: 503, headers: { 'Retry-After': '300' } })
    }
    const { data: cached, error } = await db.from('hot_radar_cache').select(payloadColumns).eq('id','latest').single()
    if (error) throw error
    return NextResponse.json({
      ...selectHotRadarSections(cached as HotRadarPayload, sections),
      cache: { ...sourceMeta,computedAt: global.computed_at, sectionUpdatedAt: global.section_updated_at, failedSections: global.failed_sections ?? [] },
    })
  } catch (error) {
    console.error('Hot radar cache read failed', error)
    return NextResponse.json({ error: '热词资料读取失败，请稍后重试' }, { status: 503 })
  }
}
