import assert from 'node:assert/strict'
import test from 'node:test'
import { createReviewedWordsHandler, inShard, mergeWordLinks, parseShard, type ReviewedWordsService } from '../lib/word-review'
import { allowsServiceAuthPath } from '../lib/service-api-access'
import { cleanAgentFeedSettings, AGENT_FEED_DEFAULTS } from '../lib/agent-feed-settings'
import { externalFeedUrl, publicFeedSource, type AgentFeedSourceRow } from '../lib/agent-feed-sources'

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
            if (kind === 'lte') return row[column] != null && (row[column] as number) <= (value as number)
            return true
          }))
          let range: [number, number] | undefined
          const query = {
            eq(column: string, value: unknown) { call.filters.push([`eq:${column}`, value]); return query },
            in(column: string, values: unknown[]) { call.filters.push([`in:${column}`, values]); return query },
            lte(column: string, value: unknown) { call.filters.push([`lte:${column}`, value]); return query },
            not(column: string) { call.filters.push([`not:${column}`, null]); return query },
            order() { return query },
            limit() { return query },
            range(from: number, to: number) { range = [from, to]; return query },
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            then(resolve?: any, reject?: any) { return Promise.resolve({ data: range ? rows().slice(range[0], range[1] + 1) : rows(), error: null }).then(resolve, reject) },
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

test('[R1b] 竞品日收（昨日新增）不要的站点：只去掉文章页里的，排名页照给（负责人 2026-12-07）', () => {
  const links = mergeWordLinks([{ url: 'https://k.com/rank', title: '排名页', site: 'k.com' }],
    ['https://m.k.com/a', 'https://ok.com/b'], 5, [], ['k.com'])
  assert.deepEqual(links.map(l => l.url), ['https://k.com/rank', 'https://ok.com/b'])
  const s = cleanAgentFeedSettings({ articleBlockedSites: 'www.K.com\nhttps://x.cn/1\n不是域名' })
  assert.deepEqual(s.articleBlockedSites, ['k.com', 'x.cn'])
  assert.deepEqual(cleanAgentFeedSettings(null).articleBlockedSites, [])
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

test('[R4] 系统首页的设置：排名词也给、分类、搜索量上限、至少几条链接、不要的站点、只用排名页', async () => {
  const page = (u: string, t = '标题') => ({ url: u, title: t, site: new URL(u).hostname })
  const tables = {
    keyword_volume: [
      { keyword: '审核游戏', content_category: '游戏', content_subcategory: null, volume: 100, review_status: 'ok' },
      { keyword: '审核大词', content_category: '游戏', content_subcategory: null, volume: 90000, review_status: 'ok' },
      { keyword: '审核应用', content_category: '应用', content_subcategory: null, volume: 50, review_status: 'ok' },
      { keyword: '有问题的排名词', content_category: '游戏', content_subcategory: null, volume: 300, review_status: 'issue' },
    ],
    keyword_rank_pages: [
      { keyword: '审核游戏', content_category: '游戏', content_subcategory: null, volume: 100, pages: [page('https://a.com/1'), page('https://bad.com/1')] },
      { keyword: '审核大词', content_category: '游戏', content_subcategory: null, volume: 90000, pages: [page('https://a.com/2'), page('https://b.com/2')] },
      { keyword: '审核应用', content_category: '应用', content_subcategory: null, volume: 50, pages: [page('https://a.com/3'), page('https://b.com/3')] },
      { keyword: '排名游戏', content_category: '游戏', content_subcategory: '角色', volume: 500, pages: [page('https://a.com/4'), page('https://m.bad.com/4'), page('https://c.com/4')] },
      { keyword: '有问题的排名词', content_category: '游戏', content_subcategory: null, volume: 300, pages: [page('https://a.com/5'), page('https://b.com/5')] },
    ],
    raw_keywords: [{ keyword: '审核游戏', source_url: 'https://news.test/9' }],
    app_settings: [{ key: 'agent_word_feed', value: JSON.stringify({ words: 'both', categories: ['游戏'], maxVolume: 1000, minLinks: 2, articleLinks: false, blockedSites: 'https://www.bad.com/x' }) }],
  }
  const { service } = database(tables)
  const handler = createReviewedWordsHandler({ getService: () => service, getKeys: () => [KEY] })
  const body = await (await get(handler, '/api/agent/reviewed-words')).json()
  // 审核游戏：bad.com 去掉、文章页不用 → 只剩 1 条，不够 2 条不给；审核大词超过上限；审核应用不是游戏；有问题的排名词不给。
  assert.deepEqual(body.words.map((w: { word: string; links: { url: string }[] }) => [w.word, w.links.map(l => l.url)]), [
    ['排名游戏', ['https://a.com/4', 'https://c.com/4']],
  ])
  // ?words= 补链接：不管分类和搜索量，但不要的站点照样去掉。
  const fill = await (await get(handler, '/api/agent/reviewed-words?words=' + encodeURIComponent('审核应用,审核游戏'))).json()
  assert.deepEqual(fill.words.map((w: { word: string; links: { url: string }[] }) => [w.word, w.links.length]), [['审核应用', 2], ['审核游戏', 1]])
})

test('[R5] 设置整理：坏的值用默认；站点写法放宽、去重；两种链接都关当成都开', () => {
  assert.deepEqual(cleanAgentFeedSettings(null), AGENT_FEED_DEFAULTS)
  const s = cleanAgentFeedSettings({ words: 'x', categories: [], maxVolume: '-5', minLinks: 9, limit: 0, rankLinks: false, articleLinks: false, blockedSites: ['www.A.com', 'a.com', 'https://m.b.com/path', '不是域名'].join('\n') })
  assert.equal(s.words, 'reviewed'); assert.deepEqual(s.categories, ['游戏', '应用'])
  assert.equal(s.maxVolume, 1); assert.equal(s.minLinks, 5); assert.equal(s.limit, 1)
  assert.equal(s.rankLinks, true); assert.equal(s.articleLinks, true)
  assert.deepEqual(s.blockedSites, ['a.com', 'm.b.com'])
  assert.equal(cleanAgentFeedSettings({ maxVolume: '' }).maxVolume, null)
})

test('blocked sites are omitted from feed and link fill, while other sources remain', async () => {
  const { service } = database({
    app_settings: [{ key: 'agent_word_feed', value: { blockedSites: ['www.watermarked.example'] } }],
    keyword_volume: ['只有水印', '有其他来源'].map(keyword => ({ keyword, content_category: '游戏', review_status: 'ok' })),
    keyword_rank_pages: ['只有水印', '有其他来源'].map(keyword => ({ keyword, pages: [{ url: 'https://m.watermarked.example/guide' }] })),
    raw_keywords: [
      { keyword: '只有水印', source_url: 'https://watermarked.example/article' },
      { keyword: '有其他来源', source_url: 'https://clean.example/game' },
    ],
  })
  const handler = createReviewedWordsHandler({ getService: () => service, getKeys: () => [KEY] })
  for (const suffix of ['', '?words=' + encodeURIComponent('只有水印,有其他来源')]) {
    const response = await get(handler, '/api/agent/reviewed-words' + suffix)
    assert.equal(response.status, 200)
    const { words } = await response.json()
    assert.deepEqual(words.map((row: { word: string; links: { url: string }[] }) =>
      [row.word, row.links.map(link => link.url)]), [['有其他来源', ['https://clean.example/game']]])
  }
})

test('manual package names use the same standard field in reviewed and ranked feeds', async () => {
  for (const words of ['reviewed', 'ranked']) {
    const row = { keyword: '我世界下载', content_category: '游戏', volume: 100 }
    const { service } = database({
      app_settings: [{ key: 'agent_word_feed', value: { words } }],
      keyword_volume: [{ ...row, review_status: 'ok', package_name: '我的世界' }],
      keyword_rank_pages: [{ ...row, pages: [{ url: 'https://example.test/game' }] }],
    })
    const handler = createReviewedWordsHandler({ getService: () => service, getKeys: () => [KEY] })
    const response = await get(handler, '/api/agent/reviewed-words')
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.words[0].word, '我世界下载')
    assert.equal(body.words[0].package, '我的世界')
  }
})

test('each enabled category retains its own quota after link filtering', async () => {
  const ranked = ['游戏', '应用'].flatMap(category => Array.from({ length: 7 }, (_, i) => ({
    keyword: category + i, content_category: category, volume: 100,
    pages: i < 2 ? [] : [{ url: 'https://example.test/' + i }],
  })))
  const { service } = database({
    app_settings: [{ key: 'agent_word_feed', value: JSON.stringify({ words: 'both', limit: 3 }) }],
    keyword_rank_pages: ranked,
  })
  const handler = createReviewedWordsHandler({ getService: () => service, getKeys: () => [KEY] })
  const response = await get(handler, '/api/agent/reviewed-words')
  assert.equal(response.status, 200)
  const { words, total } = await response.json()
  assert.equal(total, 6)
  assert.deepEqual(words.map((row: { word: string }) => row.word), ['游戏2', '应用2', '游戏3', '应用3', '游戏4', '应用4'])
})

test('configured source order sets priority and a disabled source is omitted', async () => {
  const reviewed = { keyword: '人工审核词', content_category: '游戏', review_status: 'ok', volume: 100 }
  const ranked = { keyword: '排名词', content_category: '游戏', volume: 100 }
  const pages = [reviewed, ranked].map(row => ({ ...row, pages: [{ url: 'https://example.test/game' }] }))
  const read = async (sources: { id: string; enabled: boolean }[]) => {
    const { service } = database({
      app_settings: [{ key: 'agent_word_feed', value: { words: 'both', limit: 1, sources } }],
      keyword_volume: [reviewed],
      keyword_rank_pages: [pages[1], pages[0]],
    })
    const handler = createReviewedWordsHandler({ getService: () => service, getKeys: () => [KEY] })
    const response = await get(handler, '/api/agent/reviewed-words')
    assert.equal(response.status, 200)
    const { words } = await response.json()
    return words.map((row: { word: string }) => row.word)
  }
  assert.deepEqual(await read([{ id: 'ranked', enabled: true }, { id: 'reviewed', enabled: true }]), ['排名词'])
  assert.deepEqual(await read([{ id: 'ranked', enabled: false }, { id: 'reviewed', enabled: true }]), ['人工审核词'])
  assert.deepEqual(await read([]), [])
})

test('registry APIs take effect in database order while disabled and failed sources are skipped', async () => {
  const api = (id: string, enabled = true): AgentFeedSourceRow => ({
    id, kind: 'api', name: id, enabled, endpoint: 'https://supplier.example/words', bearer_env: 'AGENT_SOURCE_TEST',
  })
  const { service } = database({
    app_settings: [{ key: 'agent_word_feed', value: { limit: 2, maxVolume: 1000, blockedSites: ['blocked.example'] } }],
    keyword_volume: [{ keyword: '已标问题', review_status: 'issue' }],
  })
  const calls: string[] = []
  const handler = createReviewedWordsHandler({
    getService: () => service, getKeys: () => [KEY],
    loadSources: async () => [api('disabled', false), api('outage'), api('preferred'), api('secondary')],
    readSource: async source => {
      calls.push(source.id)
      if (source.id === 'outage') throw new Error('offline')
      const word = (keyword: string, site = source.id + '.example', volume = 10) =>
        ({ word: keyword, category: '游戏', volume, links: ['https://' + site + '/game'] })
      return source.id === 'preferred'
        ? { words: [word('同一个词'), word('已标问题'), word('超限', undefined, 1001), word('仅黑名单', 'blocked.example')] }
        : { words: [word('同一个词'), word('补足配额')] }
    },
  })
  const response = await get(handler, '/api/agent/reviewed-words')
  assert.equal(response.status, 200)
  const { words } = await response.json()
  assert.deepEqual(calls, ['outage', 'preferred', 'secondary'])
  assert.deepEqual(words.map((row: { word: string; links: { url: string }[] }) => [row.word, row.links[0].url]),
    [['同一个词', 'https://preferred.example/game'], ['补足配额', 'https://secondary.example/game']])
  assert.deepEqual(Object.keys(publicFeedSource(api('test'))), ['id', 'name', 'kind', 'enabled'])
})

test('external feed endpoints reject HTTP, literal IPs, URL credentials and alternate ports', () => {
  assert.equal(externalFeedUrl('https://supplier.example/words').hostname, 'supplier.example')
  for (const url of ['http://supplier.example/words', 'https://127.0.0.1/', 'https://[::1]/',
    'https://user:password@supplier.example/', 'https://supplier.example:8443/']) {
    assert.throws(() => externalFeedUrl(url))
  }
})

const shardTables = (n: number) => {
  const words = Array.from({ length: n }, (_, i) => `词${i}`)
  return {
    keyword_volume: words.map((keyword, i) => ({ keyword, content_category: i % 2 ? '应用' : '游戏', content_subcategory: null, volume: 10, review_status: 'ok' })),
    keyword_rank_pages: words.map(keyword => ({ keyword, pages: [{ url: `https://a.com/${encodeURIComponent(keyword)}`, title: '页', site: 'a.com' }] })),
  }
}
const wordsOf = async (r: Response) => ((await r.json()) as { words: { word: string }[] }).words.map(w => w.word)

test('[S1] 分片：两份合起来正好是全部、互不重复、大致各一半；不带参数和以前一样', async () => {
  const handler = createReviewedWordsHandler({ getService: () => database(shardTables(400)).service, getKeys: () => [KEY] })
  const all = await wordsOf(await get(handler, '/api/agent/reviewed-words'))
  const [a, b] = await Promise.all(['0/2', '1/2'].map(async s => wordsOf(await get(handler, `/api/agent/reviewed-words?shard=${s}`))))
  assert.equal(all.length, 400)
  assert.deepEqual([...a, ...b].sort(), [...all].sort())
  assert.equal(a.filter(w => b.includes(w)).length, 0)
  assert.ok(a.length > 160 && b.length > 160, `${a.length}/${b.length}`)
  assert.deepEqual(await wordsOf(await get(handler, '/api/agent/reviewed-words?shard=0/1')), all)
})

test('[S2] 分片后每类上限照样取得满，会接着往后读', async () => {
  const tables = { ...shardTables(4000), app_settings: [{ key: 'agent_word_feed', value: cleanAgentFeedSettings({ ...AGENT_FEED_DEFAULTS, limit: 500 }) }] }
  const handler = createReviewedWordsHandler({ getService: () => database(tables).service, getKeys: () => [KEY] })
  const lists = await Promise.all(['0/2', '1/2'].map(async s => wordsOf(await get(handler, `/api/agent/reviewed-words?shard=${s}`))))
  assert.deepEqual(lists.map(l => l.length), [1000, 1000])
  assert.equal(new Set(lists.flat()).size, 2000)
})

test('[S3] 同一个词的不同写法归同一份；参数写错返回 400，不当成没带；补链接不看分片', async () => {
  for (const [x, y] of [['Foo Bar', 'foobar'], ['王者荣耀：国际版', '王者荣耀 国际版'], ['ＡＢＣ', 'abc']])
    assert.equal(inShard(x, { index: 0, count: 2 }), inShard(y, { index: 0, count: 2 }))
  assert.equal(parseShard(null), null)
  const handler = createReviewedWordsHandler({ getService: () => database(shardTables(20)).service, getKeys: () => [KEY] })
  for (const bad of ['', '2/2', '0/0', '1/9', '0', 'a/2', '0/2/1', '-1/2'])
    assert.equal((await get(handler, `/api/agent/reviewed-words?shard=${bad}`)).status, 400, bad)
  for (const s of ['0/2', '1/2'])
    assert.equal((await wordsOf(await get(handler, `/api/agent/reviewed-words?shard=${s}&words=${encodeURIComponent('词1,词2,词3')}`))).length, 3)
})
