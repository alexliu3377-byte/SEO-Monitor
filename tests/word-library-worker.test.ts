import assert from 'node:assert/strict'
import test from 'node:test'
import { wordLibraryCollector } from '../lib/word-library-worker'

test('word library uses shortest real prefixes and retains only each site latest row', () => {
  const collect = wordLibraryCollector(new Map([['1', 'a.test'], ['2', 'b.test']]))
  const add = (site_id: string, keyword: string, content_date: string | null) =>
    collect.add({ id: '', site_id, keyword, content_date, discovered_at: '2026-12-03T20:00:00Z' })
  add('1', '记账', null)
  add('1', '记账', '2026-11-30')
  add('1', '记账软件', '2026-12-02')
  add('2', '记账软件下载', '2026-12-03')
  add('1', '%字', '2026-12-01')
  add('2', '%字工具', '2026-12-01')
  add('1', '孤立词', '2026-12-01')
  assert.deepEqual(collect.result(), [
    { keyword: '记账', long_tail_count: 3, site_count: 2, sites: ['a.test', 'b.test'], last_date: '2026-12-04' },
    { keyword: '%字', long_tail_count: 2, site_count: 2, sites: ['a.test', 'b.test'], last_date: '2026-12-01' },
  ])
})
