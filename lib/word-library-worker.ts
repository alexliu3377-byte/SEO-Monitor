import { fetchAllRows } from './supabase-paginate'

type RawKeyword = { id: string; site_id: string; keyword: string; content_date: string | null; discovered_at: string }
type KeywordStats = { sites: Set<string>; lastDate: string }

function mytDate(value: string | number) {
  const ms = typeof value === 'number' ? value : Date.parse(value)
  if (!Number.isFinite(ms)) throw new Error('Invalid word library discovery date')
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10)
}

export function wordLibraryCollector(domains: Map<string, string>) {
  const siteKeywords = new Map<string, Set<string>>()
  const keywords = new Map<string, KeywordStats>()
  function add(row: RawKeyword) {
    const domain = domains.get(row.site_id)
    if (!domain) return
    const seen = siteKeywords.get(row.site_id) ?? new Set<string>()
    if (seen.has(row.keyword)) return
    seen.add(row.keyword)
    siteKeywords.set(row.site_id, seen)
    const stats = keywords.get(row.keyword) ?? { sites: new Set<string>(), lastDate: '' }
    stats.sites.add(domain)
    const date = row.content_date ?? mytDate(row.discovered_at)
    if (date > stats.lastDate) stats.lastDate = date
    keywords.set(row.keyword, stats)
  }
  function result() {
    const rows: { keyword: string; long_tail_count: number; site_count: number; sites: string[]; last_date: string }[] = []
    let base: string | undefined
    let total = 0
    let domains = new Set<string>()
    let date = ''
    const finish = () => {
      if (base !== undefined && total >= 2) {
        rows.push({ keyword: base, long_tail_count: total, site_count: domains.size, sites: [...domains].sort(), last_date: date })
      }
    }
    // Lexical order keeps every literal prefix beside all of its descendants.
    // The first observed keyword in a run is the shortest existing base.
    for (const keyword of [...keywords.keys()].sort()) {
      if (base === undefined || base.length === 0 || !keyword.startsWith(base)) {
        finish()
        base = keyword
        domains = new Set()
        date = ''
        total = 0
      }
      const stats = keywords.get(keyword)!
      for (const domain of stats.sites) domains.add(domain)
      if (stats.lastDate > date) date = stats.lastDate
      total++
    }
    finish()
    return rows.sort((a, b) => b.last_date.localeCompare(a.last_date) || b.long_tail_count - a.long_tail_count
      || b.site_count - a.site_count || a.keyword.localeCompare(b.keyword))
  }
  return { add, result }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function computeGlobalWordLibraryOnRunner(service: any, now = Date.now()) {
  const date = mytDate(now - 30 * 86_400_000)
  const cutoff = new Date(date + 'T00:00:00+08:00').toISOString()
  const highWater = new Date(now).toISOString()
  const sites = await fetchAllRows<{ id: string; domain: string }>((from, to) =>
    service.from('sites').select('id,domain').order('id').range(from, to))
  const collect = wordLibraryCollector(new Map(sites.map(site => [site.id, site.domain])))
  let cursor: RawKeyword | undefined
  for (;;) {
    let query = service.from('raw_keywords').select('id,site_id,keyword,content_date,discovered_at')
      .gte('discovered_at', cutoff).lte('discovered_at', highWater)
      .order('discovered_at', { ascending: false }).order('id', { ascending: false }).limit(1000)
    if (cursor) {
      query = query.or('discovered_at.lt.' + cursor.discovered_at + ',and(discovered_at.eq.' +
        cursor.discovered_at + ',id.lt.' + cursor.id + ')')
    }
    const { data, error } = await query
    if (error || !Array.isArray(data)) throw new Error('Word library source read failed: ' + (error?.message ?? 'invalid result'))
    const page: RawKeyword[] = data
    for (const row of page) collect.add(row)
    if (page.length === 0) break
    const next = page[page.length - 1]
    if (next.id === cursor?.id) throw new Error('Word library pagination did not advance')
    cursor = next
  }
  return collect.result()
}
