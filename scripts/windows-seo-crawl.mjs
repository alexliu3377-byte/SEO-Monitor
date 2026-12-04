import { execFile } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { BACKUP_DELAY, CUTOFF_MINUTE, REPORT_MINUTE, SEO_STEPS, formatMinute,
  malaysiaClock, matchingSeoRun, pickSeoStatus, seoRunStatus } from './seo-crawl-schedule.mjs'

const exec = promisify(execFile)
const ownerRepo = 'alexliu3377-byte/SEO-Monitor'
const workflow = 'daily-crawl.yml'
const gh = process.env.SEO_GH_EXECUTABLE || 'C:\\Program Files\\GitHub CLI\\gh.exe'
const directory = resolve(process.env.SEO_CRAWL_STATE_DIR || 'C:\\trend-collector-data\\seo-crawl')
const labels = {
  complete: '已入库', partial: '已入库但有站点缺项', running: '抓取或入库处理中',
  queued: '等待 GitHub 开始', failed: '失败', skipped: '自动任务已跳过', missing: '暂无任务',
}

async function cli(args) {
  const { stdout } = await exec(gh, args, {
    timeout: 25000, maxBuffer: 8500000, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1' },
  })
  return stdout
}

async function readAll(url, field) {
  const pages = JSON.parse(await cli(['api', '--paginate', '--slurp', url]))
  if (!Array.isArray(pages) || !pages.length || pages.some(page => !Array.isArray(page[field]))) {
    throw new Error('Unexpected GitHub Actions response')
  }
  return pages.flatMap(page => page[field])
}

export async function readNightlyRuns(date, read = readAll) {
  const start = new Date(date + 'T00:00:00+08:00').toISOString()
  const params = new URLSearchParams({ branch: 'main', created: '>=' + start, per_page: '100' })
  const observed = await read('repos/' + ownerRepo + '/actions/workflows/' + workflow + '/runs?' + params, 'workflow_runs')
  const entries = observed.flatMap(run => {
    const step = matchingSeoRun(run, date)
    return step ? [{ run, step }] : []
  })
  const statuses = await Promise.all(entries.map(async ({ run, step }) => {
    const jobs = await read('repos/' + ownerRepo + '/actions/runs/' + run.id + '/jobs?per_page=100', 'jobs')
    return { step, run, status: seoRunStatus(run, jobs) }
  }))
  return Object.fromEntries(Object.keys(SEO_STEPS).map(step => {
    const runs = statuses.filter(item => item.step === step)
    return [step, { ...pickSeoStatus(runs.map(item => item.status)),
      fallbackExists: runs.some(item => item.run.event === 'workflow_dispatch') }]
  }))
}

export function backupSteps(statuses, clock) {
  if (clock.minute >= CUTOFF_MINUTE) return []
  return Object.keys(SEO_STEPS).filter(step => {
    const status = statuses[step]
    return clock.minute >= SEO_STEPS[step].minute + BACKUP_DELAY && !status.started && !status.fallbackExists
  })
}

function renderReport(statuses, clock) {
  return [
    '奇心内容发布系统 · SEO 抓取早报  ' + clock.date,
    '核对时间 ' + formatMinute(clock.minute) + ' MYT',
    ...Object.entries(SEO_STEPS).map(([step, rule]) => {
      const item = statuses[step]
      return '- ' + rule.label + ' · ' + labels[item.state]
        + (item.id ? ' · https://github.com/' + ownerRepo + '/actions/runs/' + item.id : '')
    }),
  ].join('\n') + '\n'
}

async function writeOnce(path, text) {
  try {
    await writeFile(path, text, { flag: 'wx' })
    return true
  } catch (error) {
    if (error.code === 'EEXIST') return false
    throw error
  }
}

async function main() {
  const dry = process.argv.includes('--dry-run')
  const clock = malaysiaClock()
  const firstBackup = SEO_STEPS.keywords.minute + BACKUP_DELAY
  if (!dry && (clock.minute < firstBackup || clock.minute >= CUTOFF_MINUTE)) return
  const statuses = await readNightlyRuns(clock.date)
  const report = renderReport(statuses, clock)
  const due = backupSteps(statuses, clock)
  if (dry) {
    console.log(report.trimEnd())
    console.log('补发候选（演练） ' + (due.join(', ') || '无'))
    return
  }

  await mkdir(directory, { recursive: true })
  let failures = 0
  for (const step of due) {
    const now = malaysiaClock()
    if (now.date !== clock.date || now.minute >= CUTOFF_MINUTE) break
    const receipt = join(directory, 'dispatch-' + clock.date + '-' + step + '.txt')
    if (!await writeOnce(receipt, new Date().toISOString() + ' · 补发请求已发起，等候确认\n')) continue
    try {
      const result = await cli(['workflow', 'run', workflow, '-R', ownerRepo, '--ref', 'main',
        '-f', 'step=' + step, '-f', 'date=' + clock.date, '-f', 'fallback=true'])
      const runUrl = result.trim().match(/https:\/\/github\.com\/alexliu3377-byte\/SEO-Monitor\/actions\/runs\/\d+/i)?.[0]
      await writeFile(receipt, '补发请求已被 GitHub 接受' + (runUrl ? ' · ' + runUrl : '') + '\n', { flag: 'a' })
    } catch {
      failures++
      await writeFile(receipt, '补发结果未确认，请查看 Actions；当天不会再自动发出相同请求。\n', { flag: 'a' })
    }
  }
  if (clock.minute >= REPORT_MINUTE) {
    const dated = join(directory, 'morning-' + clock.date + '.txt')
    if (await writeOnce(dated, report)) await writeFile(join(directory, '最新早报.txt'), report)
  }
  if (failures) process.exitCode = 1
}

if (import.meta.main) {
  main().catch(async () => {
    const message = '无法核对 GitHub Actions 或保存 SEO 调度状态，请检查本机网络、GitHub CLI 或日志目录。'
    console.error(message)
    if (!process.argv.includes('--dry-run')) {
      try {
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, 'errors-' + malaysiaClock().date + '.log'), new Date().toISOString() + ' ' + message + '\n', { flag: 'a' })
      } catch { /* Task Scheduler retains the failure exit status. */ }
    }
    process.exitCode = 1
  })
}
