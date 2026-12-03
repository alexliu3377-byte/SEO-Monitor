import assert from 'node:assert/strict'
import test from 'node:test'
import { createReviewedWordsHandler, mergeWordLinks, type ReviewedWordsService } from '../lib/word-review'
import { allowsServiceAuthPath } from '../lib/service-api-access'

const KEY = 'k'.repeat(32)
type Call = { table: string; filters: [string, unknown][] }
function database(tables: Record<string, Record<string, unknown>[]>) {
  const calls: Call[] = []
  const service = {
    from(table: string) {
      return {
        select() {
          const call: Call = { table, filters: [] }
          calls.push(call)
          const rows = () => (tables[table] ?? []).filter(row => call.filters.every(([op, value]) => {
            const [kind, column] = op.split(':')
            if (kind === 'eq') return row[column] === value
            if (kind === 'in') return (value as unknown[]).includes(row[column])
            if (kind === 'not') return row[column] != null
            return true
          }))
          const query = {
            eq(column: string, value: unknown) { call.filters.push([`eq:${column}`, value]); return query },
            in(column: string, values: unknown[]) { call.filters.push([`in:${column}`, values]); return query },
            not(column: string) { call.filters.push([`not:${column}`, null]); return query },
            order() { return query },
            limit() { return query },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            then(resolve?: any, reject?: any) { return Promise.resolve({ data: rows(), error: null }).then(resolve, reject) },
          }
          return query
        },
      }
    },
  } as unknown as ReviewedWordsService
  return { service, calls }
}
const get = (handler: (r: Request) => Promise<Response>, path: string, key = KEY) =>
  handler(new Request(`https://x.test${path}`, { headers: { authorization: `Bearer ${key}` } }))

test('[R1] 链接先给排名页（有标题的在前），再给竞品日收的文章页；同一页只给一次，wap. 不要，最多 5 条', () => {
  const links = mergeWordLinks([
    { url: 'https://www.a.com/game/1', title: '', site: 'a.com' },
    { url: 'https://b.com/2', title: '星空农场下载', site: 'b.com' },
  ], ['https://m.a.com/game/1/', 'https://wap.c.com/3', 'https://d.com/4', 'https://e.com/5', 'https://f.com/6', 'https://g.com/7'])
  assert.deepEqual(links.map(l => [l.url, l.title]), [
    ['https://b.com/2', '星空农场下载'], ['https://www.a.com/game/1', ''], ['https://d.com/4', ''], ['https://e.com/5', ''], ['https://f.com/6', ''],
  ])
})

test('[R2] 只给审核为能做的游戏 / 应用词，带两种链接；没有链接的不给；要密钥', async () => {
  const { service } = database({
    keyword_volume: [
      { keyword: '星空农场', content_category: '游戏', content_subcategory: '模拟', volume: 300, review_status: 'ok' },
      { keyword: '记账本', content_category: '应用', content_subcategory: null, volume: 90, review_status: 'ok' },
      { keyword: '没链接', content_category: '游戏', content_subcategory: null, volume: 10, review_status: 'ok' },
      { keyword: '待审核的', content_category: '游戏', content_subcategory: null, volume: 999, review_status: 'pending' },
      { keyword: '资讯词', content_category: '资讯', content_subcategory: null, volume: 50, review_status: 'ok' },
    ],
    keyword_rank_pages: [
      { keyword: '星空农场', pages: [{ url: 'https://a.com/1', title: '星空农场官方下载', site: 'a.com' }] },
      { keyword: '待审核的', pages: [{ url: 'https://a.com/9', title: 'x', site: 'a.com' }] },
    ],
    raw_keywords: [
      { keyword: '星空农场', source_url: 'https://b.com/2' },
      { keyword: '记账本', source_url: 'https://c.com/3' },
      { keyword: '记账本', source_url: null },
    ],
  })
  const handler = createReviewedWordsHandler({ getService: () => service, getKeys: () => [KEY] })
  assert.equal((await get(handler, '/api/agent/reviewed-words', 'wrong'.repeat(8))).status, 401)
  const body = await (await get(handler, '/api/agent/reviewed-words')).json()
  assert.deepEqual(body.words.map((w: { word: string; category: string; links: { url: string; title: string }[] }) => [w.word, w.category, w.links.map(l => l.title || l.url)]), [
    ['星空农场', '游戏', ['星空农场官方下载', 'https://b.com/2']],
    ['记账本', '应用', ['https://c.com/3']],
  ])
  assert.equal(allowsServiceAuthPath('/api/agent/reviewed-words'), true)
})

test('[R3] ?words= 只查这几个词的链接，不管审核状态（奇心 Agent 补链接用）', async () => {
  const { service, calls } = database({
    keyword_volume: [{ keyword: '待审核的', content_category: '游戏', content_subcategory: null, volume: 5, review_status: 'pending' }],
    keyword_rank_pages: [{ keyword: '待审核的', pages: [{ url: 'https://a.com/9', title: '标题', site: 'a.com' }] }],
    raw_keywords: [{ keyword: '库里没有的词', source_url: 'https://z.com/1' }],
  })
  const handler = createReviewedWordsHandler({ getService: () => service, getKeys: () => [KEY] })
  const body = await (await get(handler, '/api/agent/reviewed-words?words=' + encodeURIComponent('待审核的,库里没有的词,没任何链接'))).json()
  assert.deepEqual(body.words.map((w: { word: string; category: string; links: unknown[] }) => [w.word, w.category, w.links.length]), [['待审核的', '游戏', 1], ['库里没有的词', '', 1]])
  assert.equal(calls.some(c => c.filters.some(([op]) => op === 'eq:review_status')), false)
})
