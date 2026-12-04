import { fetchAllRows } from './supabase-paginate'
import { getAssignedSiteDomains } from './task-group-access'

export interface AdminRadarFilters {
  rankDomains?: string[] | null
  newDomains?: string[] | null
}

function normalizeExactDomain(value: string) {
  return value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '')
}

function exactDomains(values: string[] | null | undefined) {
  return [...new Set((values ?? []).map(normalizeExactDomain).filter(Boolean))]
}

/**
 * Radar SQL historically treats a root domain as also matching its `www`
 * alias. That product behaviour is retained for super/normal users, but an
 * assigned admin must never cross into a separately registered alias.
 *
 * This check also rejects an empty effective filter so a scoped request can
 * never fall back to the fleet-global cache.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function adminRadarScopeIsSafe(service: any, userId: string, filters: AdminRadarFilters, requireNewDomains = false) {
  const rankDomains = exactDomains(filters.rankDomains)
  const newDomains = exactDomains(filters.newDomains)
  const effectiveDomains = requireNewDomains
    ? newDomains
    : [...new Set([...rankDomains, ...newDomains])]
  if (effectiveDomains.length === 0) return false

  const assignedDomains = await getAssignedSiteDomains(service, userId, true)
  if (effectiveDomains.some(domain => !assignedDomains.has(domain))) return false

  const sites = await fetchAllRows<{ domain: string }>((from, to) => service.from('sites')
    .select('domain')
    .order('id', { ascending: true })
    .range(from, to))
  const registeredDomains = new Set(sites.map(site => normalizeExactDomain(site.domain)).filter(Boolean))
  return effectiveDomains.every(domain => {
    const root = domain.replace(/^www\./, '')
    // Existing radar SQL and caches collapse root/www. Permit that scope only
    // when every separately registered alias is also explicitly assigned.
    return [root, `www.${root}`].every(alias => !registeredDomains.has(alias) || assignedDomains.has(alias))
  })
}
