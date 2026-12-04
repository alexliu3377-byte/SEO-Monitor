import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { adminRadarScopeIsSafe } from '../lib/admin-radar-scope'

type Row = Record<string, unknown>

function radarService(sites: Array<{ id: string; domain: string }>, grantIds: string[]) {
  return {
    from(table: string) {
      const rows: Row[] = table === 'sites'
        ? [...sites]
        : grantIds.map(siteId => ({ user_id: 'admin-a', site_id: siteId }))
      const filters: Array<(row: Row) => boolean> = []
      const current = () => rows.filter(row => filters.every(filter => filter(row)))
      const query = {
        select() { return query },
        eq(column: string, value: unknown) { filters.push(row => row[column] === value); return query },
        in(column: string, values: unknown[]) { filters.push(row => values.includes(row[column])); return query },
        order() { return query },
        range(from: number, to: number) { return Promise.resolve({ data: current().slice(from, to + 1), error: null }) },
        then(resolve: (value: { data: Row[]; error: null }) => unknown, reject: (error: unknown) => unknown) {
          return Promise.resolve({ data: current(), error: null }).then(resolve, reject)
        },
      }
      return query
    },
  }
}

test('admin radar fails closed for empty filters and unassigned root/www aliases', async () => {
  const sites = [{ id: 'root', domain: 'example.com' }, { id: 'www', domain: 'www.example.com' }]
  assert.equal(await adminRadarScopeIsSafe(radarService(sites, ['root']), 'admin-a', { rankDomains: ['example.com'], newDomains: [] }), false)
  assert.equal(await adminRadarScopeIsSafe(radarService(sites, ['www']), 'admin-a', { rankDomains: ['www.example.com'], newDomains: [] }), false)
  assert.equal(await adminRadarScopeIsSafe(radarService(sites, ['root', 'www']), 'admin-a', { rankDomains: ['example.com'], newDomains: [] }), true)
  assert.equal(await adminRadarScopeIsSafe(radarService(sites, ['root', 'www']), 'admin-a', { rankDomains: [], newDomains: [] }), false)
  assert.equal(await adminRadarScopeIsSafe(radarService(sites, ['root', 'www']), 'admin-a', { rankDomains: ['example.com'], newDomains: [] }, true), false)
})

test('all radar endpoints enforce an admin scope and reads never rebuild caches', () => {
  for (const path of ['hot-radar', 'radar-daily', 'wordlib']) {
    const route = readFileSync(new URL('../app/api/' + path + '/route.ts', import.meta.url), 'utf8')
    assert.match(route, /!groupId && profile.role === 'admin'/)
    assert.match(route, /adminRadarScopeIsSafe/)
    assert.doesNotMatch(route, /refreshGroupHotRadarCache/)
  }
})
