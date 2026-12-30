import { createClient, createServiceClient } from '@/lib/supabase-server'

// 奇心 Agent 取词、过滤规则的设置只给超管（super）。
export async function requireSuper() {
  const { data: { user } } = await (await createClient()).auth.getUser()
  if (!user) return { status: 401 as const, service: null }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const service = createServiceClient() as any
  const { data: profile } = await service.from('user_profiles').select('role').eq('id', user.id).maybeSingle()
  if (profile?.role !== 'super') return { status: 403 as const, service: null }
  return { status: 200 as const, service }
}
