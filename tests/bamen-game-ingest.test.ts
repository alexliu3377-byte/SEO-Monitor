import assert from 'node:assert/strict'
import test from 'node:test'
import { isCollectorContentSource, parseCollectorContentItem } from '../lib/content-feed-ingest'
import { parseContentFeedSources } from '../lib/content-feed'

test('八门神器入库按官方详情链接取稳定 ID，并保留日期', () => {
  const payload = {
    url: 'https://m.bamenshenqi.com/game/123.html?tracking=1', title: ' 示例游戏 ',
    publishedAt: '2026-11-27T10:10:25.000Z', category: 'new_game', sourceId: 'other',
    coverUrl: 'https://example.com/icon.png', summary: ' 小米SU7模组 ',
  }
  assert.equal(isCollectorContentSource('bamenshenqi'), true)
  assert.deepEqual(parseContentFeedSources('bamenshenqi'), { sources: ['bamenshenqi'], invalid: [] })
  assert.deepEqual(parseCollectorContentItem('bamenshenqi', payload), {
    source: 'bamenshenqi', sourceId: '123', title: '示例游戏', category: 'new_game',
    url: 'https://www.bamenshenqi.com/game/123.html', coverUrl: null, author: null, summary: '小米SU7模组',
    publishedAt: '2026-11-27T10:10:25.000Z',
  })
  assert.equal(parseCollectorContentItem('bamenshenqi', { ...payload, summary: null })?.summary, null)
  assert.equal(parseCollectorContentItem('bamenshenqi', { ...payload, url: 'https://example.com/game/123.html' }), null)
  assert.equal(parseCollectorContentItem('bamenshenqi', { ...payload, publishedAt: null }), null)
})
