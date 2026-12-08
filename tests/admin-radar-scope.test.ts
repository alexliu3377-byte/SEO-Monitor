import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import * as hotRadar from '../lib/hot-radar'
import * as radarDaily from '../lib/radar-daily'
import * as radarDates from '../lib/radar-dates'
import * as radarTabState from '../lib/radar-tab-state'
import { groupHotRadarFilterHash } from '../lib/group-hot-radar-cache'

const groupId = '12345678-1234-4234-8234-123456789abc'

for (const path of ['hot-radar', 'radar-daily', 'wordlib']) {
  test(`${path} allows shared reads for all roles and checks membership for group reads`, async () => {
    const source = readFileSync(new URL(`../app/api/${path}/route.ts`, import.meta.url), 'utf8')
    assert.match(source, /canAccessRadarGroup/)
    assert.doesNotMatch(source, /adminRadarScopeIsSafe/)
    assert.doesNotMatch(source, /refreshGroupHotRadarCache/)
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText

    for (const role of [null, 'normal', 'admin', 'super']) {
      let membershipChecks = 0
      let sharedReads = 0
      let canReadGroup = false
      const filters = { rankDomains: ['rank.example'], newDomains: ['new.example'] }
      const hash = groupHotRadarFilterHash(filters)
      let scopedReads = 0
      const service = {
        from(table: string) {
          const record = table === 'user_profiles' ? { role }
            : table === 'task_groups' ? { rank_domains: filters.rankDomains, new_domains: filters.newDomains }
            : table === 'group_hot_radar_cache' ? { filter_hash: hash, newWords: [{ keyword: 'group keyword' }] }
            : { computed_at: '2026-12-04T00:00:00Z', newWords: [{ keyword: 'shared keyword' }] }
          assert.ok(['user_profiles', 'task_groups', 'hot_radar_cache', 'group_hot_radar_cache'].includes(table))
          return {
            select(columns: string) {
              if (table === 'group_hot_radar_cache') scopedReads++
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
            assert.equal(args.p_group_id, groupId)
            if (path === 'radar-daily') assert.equal(args.p_scope, radarDaily.radarScope(filters.rankDomains, filters.newDomains).key)
            if (path === 'wordlib') assert.equal(args.p_expected_filter_hash, hash)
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
          canAccessRadarGroup: async (_db: unknown, _id: string, accessRole: string, requestedGroup: string) => {
            membershipChecks++
            assert.equal(requestedGroup, groupId)
            assert.equal(accessRole, role)
            return canReadGroup
          },
        },
        '@/lib/group-hot-radar-cache': { groupHotRadarFilterHash },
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
      assert.equal(membershipChecks, role ? 1 : 0)
      assert.equal(sharedReads, role ? 1 : 0)
      assert.equal(scopedReads, 0)
      if (role) {
        const getTab = (tab: string) => exports.GET!(new Request(
          'https://fixture.test/?groupId=' + groupId + '&sections=newWords&tab=' + tab,
        ))
        canReadGroup = true
        const member = await getTab('newWords')
        assert.equal(member.status, 200)
        assert.match(await member.text(), /group keyword/)
        assert.equal(scopedReads, 1)
        assert.equal(sharedReads, 1)
        if (path === 'radar-daily') {
          assert.equal((await getTab('cross')).status, 200)
          assert.equal(scopedReads, 2)
          filters.newDomains = []
          assert.equal((await getTab('newWords')).status, 200, 'an unset column uses shared signals')
          filters.rankDomains = []
          const defaults = await getTab('newWords')
          assert.equal(defaults.status, 200, 'an unset group uses the shared cache')
          assert.match(await defaults.text(), /group keyword/)
          assert.equal(scopedReads, 4)
          assert.equal(sharedReads, 1)
        }
      }
    }
  })
}
