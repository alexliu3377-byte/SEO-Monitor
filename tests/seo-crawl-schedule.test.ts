import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { planSeoRun, matchingSeoRun, malaysiaClock, SEO_STEPS, seoRunStatus } from '../scripts/seo-crawl-schedule.mjs'
import { reserveSeoStep } from '../scripts/seo-crawl-workflow.mjs'
import { backupSteps, readNightlyRuns } from '../scripts/windows-seo-crawl.mjs'

const date = '2026-12-05'
const time = (hour: string, day = date) => Date.parse(day + 'T' + hour + ':00+08:00')
const schedule = { event: 'schedule', cron: SEO_STEPS.keywords.cron, createdAt: time('00:05') }

test('SEO uses the Malaysian date and prevents early, late, and stale queued automatic work', () => {
  assert.deepEqual(malaysiaClock(time('00:05')), { date, minute: 5 })
  assert.equal(planSeoRun(schedule, time('00:05')).eligible, true)
  assert.equal(planSeoRun({ ...schedule, createdAt: time('00:04') }, time('00:05')).eligible, false)
  assert.equal(planSeoRun({ ...schedule, createdAt: time('23:55', '2026-12-04') }, time('00:05')).eligible, false)
  assert.equal(planSeoRun(schedule, time('08:59')).eligible, true)
  assert.equal(planSeoRun(schedule, time('09:00')).eligible, false)
  assert.equal(planSeoRun(schedule, time('01:00', '2026-12-06')).eligible, false)
})

test('Windows fallback admits only the selected full batch, exactly 30 minutes after the original slot', () => {
  const fallback = { event: 'workflow_dispatch', input: 'rank', fallback: true, date }
  assert.equal(planSeoRun(fallback, time('01:59')).eligible, false)
  assert.equal(planSeoRun(fallback, time('02:00')).eligible, true)
  assert.equal(planSeoRun(fallback, time('09:00')).eligible, false)
  assert.equal(planSeoRun({ ...fallback, date: '2026-12-04' }, time('02:00')).eligible, false)
  assert.throws(() => planSeoRun({ ...fallback, site: 'example.test' }, time('02:00')))
  assert.throws(() => planSeoRun({ ...fallback, date: '2026-02-31' }, time('02:00')))
  assert.deepEqual(planSeoRun({ event: 'schedule', input: 'tracking' }, time('16:00')),
    { step: 'tracking', date, eligible: true, automatic: false })
  assert.deepEqual(planSeoRun({ event: 'workflow_dispatch', input: 'rank', date: '2026-12-03' }, time('16:00')),
    { step: 'rank', date: '2026-12-03', eligible: true, automatic: false })
})

test('both triggers reserve the same key with an insert that leaves the winner intact', async () => {
  const owners = new Map<string, string>()
  const request: typeof fetch = async (url, init) => {
    assert.equal(new URL(String(url)).searchParams.get('on_conflict'), 'data_date,step')
    assert.ok(init)
    assert.equal(new Headers(init.headers).get('Prefer'), 'resolution=ignore-duplicates,return=representation')
    const row = JSON.parse(String(init.body))
    const key = row.data_date + '/' + row.step
    if (owners.has(key)) return Response.json([], { status: 201 })
    owners.set(key, row.run_id)
    return Response.json([{ run_id: row.run_id }], { status: 201 })
  }
  const args = { url: 'https://db.invalid', secret: 'fixture', date, step: 'rank' }
  const claimed = await Promise.all(['123', '456'].map(runId => reserveSeoStep({ ...args, runId }, request)))
  assert.deepEqual(claimed, [true, false])
  assert.equal(owners.get(date + '/rank'), '123')
})

test('Windows only fills missing starts, and a successful workflow skip is not an ingestion success', async () => {
  const run = (id: number, step: string, status: string, event = 'schedule') => ({
    id, status, event, created_at: new Date(time('01:45')).toISOString(),
    conclusion: status === 'completed' ? 'success' : null,
    display_title: event === 'schedule' ? 'SEO scheduled / ' + step : 'SEO Windows / ' + step + ' / ' + date,
  })
  const admitted = { name: 'SEO batch admitted', conclusion: 'success' }
  const finished = { name: 'SEO data complete', conclusion: 'success' }
  const partial = { name: 'SEO data partial', conclusion: 'success' }
  assert.equal(seoRunStatus(run(1, 'keywords', 'completed'), []).state, 'skipped')
  assert.equal(seoRunStatus(run(1, 'keywords', 'completed'), [{ steps: [partial] }]).state, 'partial')
  assert.equal(matchingSeoRun(run(1, 'keywords', 'completed'), '2026-12-04'), null)

  const statuses = await readNightlyRuns(date, async (url: string, field: string) => {
    if (field === 'workflow_runs') return [
      run(1, 'keywords', 'completed'), run(2, 'weight', 'in_progress'),
      run(3, 'rank', 'queued'), run(4, 'rank-title', 'queued', 'workflow_dispatch'),
      run(5, 'keywords', 'completed', 'workflow_dispatch'),
    ]
    if (url.includes('/1/jobs')) return [{ steps: [admitted, finished] }]
    if (url.includes('/2/jobs')) return [{ steps: [admitted, { name: 'Run crawl', status: 'in_progress' }] }]
    return []
  })
  assert.equal(statuses.keywords.state, 'complete')
  assert.equal(statuses.weight.state, 'running')
  assert.equal(statuses.rank.state, 'queued')
  assert.equal(statuses['rank-title'].fallbackExists, true)
  assert.deepEqual(backupSteps(statuses, malaysiaClock(time('01:59'))), [])
  assert.deepEqual(backupSteps(statuses, malaysiaClock(time('04:00'))), ['rank', 'index-pages'])
  assert.deepEqual(backupSteps(statuses, malaysiaClock(time('09:00'))), [])
})

test('workflow exposes the same step schedule and gates every entry to the crawl matrix and retry', () => {
  const yaml = readFileSync('.github/workflows/daily-crawl.yml', 'utf8')
  for (const [step, rule] of Object.entries(SEO_STEPS)) {
    assert.ok(yaml.includes('"' + rule.cron + '":"' + step + '"'))
    assert.ok(yaml.includes("cron: '" + rule.cron + "'"))
  }
  assert.match(yaml, /crawl:\s+needs: setup\s+if: needs\.setup\.outputs\.proceed == 'true'/)
  assert.match(yaml, /retry_setup:[\s\S]+?if: .+needs\.setup\.outputs\.proceed == 'true'/)
  assert.match(yaml, /finalize:[\s\S]+?if: .+needs\.setup\.outputs\.proceed == 'true'/)
})
