import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { cleanRule, cleanRules, parseSourceRules, ruleFor, ruleMatches, SUGGESTED_RULES, type RuleType, type SourceRule } from '../lib/source-rules'
import { createSourceRulesHandler } from '../lib/agent-source-rules-api'
import { mergeWordLinks, type ReviewedWordsService } from '../lib/word-review'
import { allowsServiceAuthPath } from '../lib/service-api-access'

const cases = JSON.parse(readFileSync(new URL('./source-rules-cases.json', import.meta.url), 'utf8')) as {
  clean: [unknown, string | null][]; match: [RuleType, string, string, boolean][]
}
const rule = (type: RuleType, value: string, action: SourceRule['action'] = 'block', on = true): SourceRule => ({ id: value, on, type, value, action, note: '' })

test('[SR1] 域名、路径、正则：整理和匹配（和 Agent 同一份样例）', () => {
  for (const [input, want] of cases.clean) {
    const r = cleanRule(input)
    assert.equal('rule' in r ? r.rule.value : null, want, JSON.stringify(input))
  }
  for (const [type, value, url, want] of cases.match) assert.equal(ruleMatches(rule(type, value), url), want, `${value} ${url}`)
})

test('[SR2] 停用的不管；不打开优先于核对平台；重复、写错的报第几条', () => {
  const url = 'http://www.downza.cn/soft/12.html'
  const check = rule('path', 'downza.cn/soft/', 'check'), block = rule('path', 'downza.cn/soft/12')
  assert.equal(ruleFor(url, [check, block])?.action, 'block')
  assert.equal(ruleFor(url, [check, { ...block, on: false }])?.action, 'check')
  assert.equal(ruleFor(url, [{ ...check, on: false }]), null)
  const r = cleanRules([rule('domain', 'a.com'), rule('domain', 'www.a.com'), rule('regex', '(')])
  assert.equal(r.rules.length, 1)
  assert.deepEqual(r.errors, ['第 2 条：和前面的重复', '第 3 条：正则写法不对'])
})

test('[SR3] 建议名单全部写法正确、全部停用；存过空名单就是空的', () => {
  assert.deepEqual(cleanRules(SUGGESTED_RULES), { rules: SUGGESTED_RULES, errors: [] })
  assert.ok(parseSourceRules(null).every(r => !r.on))
  assert.deepEqual(parseSourceRules('{"rules":[]}'), [])
})

test('[SR4] 给词：不打开的页面不占名额；全被挡时词照样给，不漏词', () => {
  const ranked = [{ url: 'http://pc.a.com/1', title: '电脑版' }, { url: 'http://b.com/1', title: '安卓版' }], rules = [rule('domain', 'pc.a.com')]
  assert.deepEqual(mergeWordLinks(ranked, [], 5, [], [], rules, 1).map(l => l.site), ['b.com'])
  assert.deepEqual(mergeWordLinks(ranked, [], 5, [], [], rules, 2).map(l => l.site), ['b.com', 'pc.a.com'])
  assert.deepEqual(mergeWordLinks(ranked.slice(0, 1), [], 5, [], [], rules, 1).map(l => l.site), ['pc.a.com'])
  assert.deepEqual(mergeWordLinks(ranked.slice(0, 1), [], 5, [], [], rules).length, 0)
  assert.deepEqual(mergeWordLinks(ranked, [], 5, ['pc.a.com'], [], rules, 2).map(l => l.site), ['b.com'], '原来的「不要的站点」照旧，不补回来')
})

test('[SR5] 同步接口：要密钥，只给启用的；读不到就报错，不当成没有规则', async () => {
  const key = 'k'.repeat(32)
  const make = (result: { data: unknown[] | null; error: unknown }) => {
    const query = { eq: () => query, limit: () => query, then: (ok: (v: unknown) => unknown) => Promise.resolve(result).then(ok) }
    return createSourceRulesHandler({ getService: () => ({ from: () => ({ select: () => query }) }) as unknown as ReviewedWordsService, getKeys: () => [key] })
  }
  const ask = (h: ReturnType<typeof make>, k = key) => h(new Request('https://x.test/', { headers: { authorization: `Bearer ${k}` } }))
  const saved = make({ data: [{ value: JSON.stringify({ rules: [rule('domain', 'a.com'), rule('domain', 'b.com', 'block', false)] }) }], error: null })
  assert.equal((await ask(saved, 'x'.repeat(32))).status, 401)
  const body = await (await ask(saved)).json()
  assert.deepEqual(body.rules.map((r: SourceRule) => r.value), ['a.com'])
  assert.match(body.version, /^[a-f0-9]{16}$/)
  assert.deepEqual((await (await ask(make({ data: [], error: null }))).json()).rules, [], '没存过：建议名单都停用，等于没有规则')
  assert.equal((await ask(make({ data: null, error: {} }))).status, 500)
  assert.ok(allowsServiceAuthPath('/api/agent/source-rules'))
  assert.ok(!allowsServiceAuthPath('/api/agent-source-rules'))
})
