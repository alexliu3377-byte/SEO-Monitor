import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import * as classification from '../lib/keyword-classification'
import * as reviewStatus from '../lib/word-review-status'

const source = readFileSync(new URL('../app/api/keyword-classification/route.ts', import.meta.url), 'utf8')
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const url = 'https://fixture.test/api/keyword-classification'

function fixture(conflict = false) {
  const calls: unknown[][] = []
  const service = {
    from(table: string) {
      assert.ok(['user_profiles', 'word_review_queue'].includes(table))
      const chain = {
        select: () => chain, eq: () => chain, gt: () => chain, order: () => chain,
        maybeSingle: async () => ({ data: { role: 'normal', is_active: true } }),
        lte: (...args: unknown[]) => { calls.push(['lte', ...args]); return chain },
        range: async (...args: unknown[]) => { calls.push(['range', ...args]); return { data: [], count: 0 } },
      }
      return chain
    },
    async rpc(name: string, args?: unknown) {
      if (name === 'keyword_classification_summary') return { data: [] }
      calls.push([name, args])
      return { error: conflict ? { code: '40001' } : null }
    },
  }
  const modules: Record<string, unknown> = {
    'next/server': { NextResponse: { json: Response.json } },
    'next/cache': { unstable_cache: (fn: unknown) => fn, revalidateTag: () => calls.push(['refresh']) },
    '@/lib/keyword-classification': classification,
    '@/lib/word-review-status': reviewStatus,
    '@/lib/supabase-server': {
      createClient: async () => ({ auth: { getUser: async () => ({ data: { user: { id: 'reviewer' } } }) } }),
      createServiceClient: () => service,
    },
  }
  const exports = {} as Record<'GET' | 'PATCH', (req: Request) => Promise<Response>>
  vm.runInNewContext(code, { exports, URL, console, require: (name: string) => modules[name] })
  return { ...exports, calls }
}

test('word review filters the complete result set by volume before pagination', async () => {
  const { GET, calls } = fixture()
  assert.equal((await GET(new Request(url + '?maxVolume=1000&page=1'))).status, 200)
  assert.deepEqual(calls, [['lte', 'volume', 1000], ['range', 50, 99]])
  assert.equal((await GET(new Request(url + '?maxVolume=-1'))).status, 400)
})

test('mixed review creates one RPC call and invalid or stale batches do not refresh', async () => {
  const items = [{ keyword: '游戏示例', decision: 'ok', category: '游戏', packageName: ' 我的世界 ' }, { keyword: '问题词', decision: 'issue' }]
  const request = (rows: unknown[]) => new Request(url, { method: 'PATCH', body: JSON.stringify({ action: 'review', items: rows, note: '重复内容' }) })
  const { PATCH, calls } = fixture()
  assert.equal((await PATCH(request([items[0], items[0]]))).status, 400)
  assert.equal(calls.length, 0)
  assert.equal((await PATCH(request(items))).status, 200)
  assert.deepEqual(calls.map(call => call[0]), ['submit_pending_word_review', 'refresh'])
  const batch = JSON.parse(JSON.stringify(calls[0][1]))
  assert.deepEqual(batch.p_items.map((row: { decision: string }) => row.decision), ['ok', 'issue'])
  assert.equal(batch.p_items[0].package_name, '我的世界')
  assert.equal(batch.p_items[1].package_name, null)
  assert.equal(batch.p_note, '重复内容')
  const stale = fixture(true)
  assert.equal((await stale.PATCH(request(items))).status, 409)
  assert.deepEqual(stale.calls.map(call => call[0]), ['submit_pending_word_review'])
})
