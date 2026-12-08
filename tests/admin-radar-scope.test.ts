import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import * as hotRadar from '../lib/hot-radar'
import * as radarDaily from '../lib/radar-daily'
import * as radarDates from '../lib/radar-dates'
import * as radarTabState from '../lib/radar-tab-state'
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

const groupId = '12345678-1234-4234-8234-123456789abc'

for (const path of ['hot-radar', 'radar-daily', 'wordlib']) {
  test(`${path} allows shared reads for all roles and checks membership for group reads`, async () => {
    const source = readFileSync(new URL(`../app/api/${path}/route.ts`, import.meta.url), 'utf8')
    assert.match(source, /adminRadarScopeIsSafe/)
    assert.doesNotMatch(source, /refreshGroupHotRadarCache/)
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText

    for (const role of [null, 'normal', 'admin', 'super']) {
      let membershipChecks = 0
      let sharedReads = 0
      let adminMember = false
      let adminAssigned = false
      let scopedReads = 0
      const service = {
        from(table: string) {
          const record = table === 'user_profiles' ? { role }
            : table === 'task_groups' ? { rank_domains: ['example.com'], new_domains: ['example.com'] }
            : { computed_at: '2026-12-04T00:00:00Z', newWords: [{ keyword: 'shared keyword' }] }
          assert.ok(['user_profiles', 'task_groups', 'hot_radar_cache'].includes(table))
          return {
            select(columns: string) {
              if (table === 'hot_radar_cache' && columns.includes('payload->')) sharedReads++
              return this
            },
            eq() { return this },
            single: async () => ({ data: record }),
            maybeSingle: async () => ({ data: record }),
          }
        },
        rpc: async (name: string, args: Record<string, unknown>) => {
          assert.ok(['get_daily_radar_page', 'get_wordlib_cache_page'].includes(name))
          if (args.p_group_id) {
            assert.equal(name, 'get_daily_radar_page')
            assert.equal(args.p_group_id, groupId)
            assert.equal(args.p_scope, radarDaily.radarScope(['example.com'], ['example.com']).key)
            scopedReads++
            return { data: { cacheReady: true, data: [{ keyword: 'group keyword' }], total: 1 } }
          }
          if (name === 'get_daily_radar_page') assert.equal(args.p_scope, 'global')
          sharedReads++
          return { data: { cacheReady: true, data: [{ keyword: 'shared keyword' }], total: 1 } }
        },
      }
      const dependencies: Record<string, unknown> = {
        'next/server': { NextResponse: { json: Response.json } },
        '@/lib/supabase-server': {
          createClient: async () => ({ auth: { getUser: async () => ({ data: { user: role ? { id: 'u' } : null } }) } }),
          createServiceClient: () => service,
        },
        '@/lib/task-group-access': {
          canAccessTaskGroup: async (_db: unknown, _id: string, accessRole: string) => {
            membershipChecks++
            return accessRole === 'normal' ? adminMember : accessRole === 'admin' && adminAssigned
          },
        },
        '@/lib/admin-radar-scope': { adminRadarScopeIsSafe: (_db: unknown, _id: string, filters: { rankDomains: string[]; newDomains: string[] }) => {
          assert.ok(adminAssigned)
          return filters.rankDomains.length === 0 && filters.newDomains.length === 1
        } },
        '@/lib/group-hot-radar-cache': {},
        '@/lib/hot-radar': hotRadar,
        '@/lib/radar-daily': radarDaily,
        '@/lib/radar-dates': radarDates,
        '@/lib/radar-tab-state': radarTabState,
      }
      const exports: { GET?: (request: Request) => Promise<Response> } = {}
      vm.runInNewContext(code, { exports, URL, console, require: (name: string) => dependencies[name] })
      assert.ok(exports.GET)
      const shared = await exports.GET(new Request('https://fixture.test/?tab=wordLib&sections=newWords'))
      assert.equal(shared.status, role ? 200 : 401, `shared read for ${role}`)
      assert.equal(sharedReads, role ? 1 : 0)
      assert.equal(membershipChecks, 0)
      if (role) assert.match(await shared.text(), /shared keyword/)
      const scoped = await exports.GET(new Request(`https://fixture.test/?groupId=${groupId}`))
      assert.equal(scoped.status, role ? 403 : 401, `group read for ${role}`)
      assert.equal(membershipChecks, role ? (role === 'admin' && path === 'radar-daily' ? 2 : 1) : 0)
      assert.equal(sharedReads, role ? 1 : 0)
      if (role === 'admin' && path === 'radar-daily') {
        const getTab = (tab: string) => exports.GET!(new Request(
          'https://fixture.test/?groupId=' + groupId + '&tab=' + tab,
        ))
        assert.equal(scopedReads, 0)
        adminMember = true
        const member = await getTab('newWords')
        assert.equal(member.status, 200)
        assert.match(await member.text(), /group keyword/)
        assert.equal(scopedReads, 1)
        adminMember = false
        adminAssigned = true
        assert.equal((await getTab('newWords')).status, 200)
        assert.equal((await getTab('cross')).status, 403)
        assert.equal(scopedReads, 2)
      }
    }
  })
}
