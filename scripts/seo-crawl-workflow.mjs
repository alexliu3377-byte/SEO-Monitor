import { appendFileSync } from 'node:fs'
import { CUTOFF_MINUTE, SEO_STEPS, formatMinute, insideWindow, malaysiaClock, planSeoRun } from './seo-crawl-schedule.mjs'

function output(values) {
  appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(values).map(([key, value]) => key + '=' + value + '\n').join(''))
}

async function githubCreatedAt(env) {
  const response = await fetch(env.GITHUB_API_URL + '/repos/' + env.GITHUB_REPOSITORY + '/actions/runs/' + env.GITHUB_RUN_ID, {
    headers: { Authorization: 'Bearer ' + env.SEO_GITHUB_TOKEN, Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error('Could not identify GitHub run date (HTTP ' + response.status + ')')
  return (await response.json()).created_at
}

export async function reserveSeoStep({ url, secret, date, step, runId }, request = fetch) {
  const endpoint = new URL('/rest/v1/crawl_step_completion', url)
  endpoint.search = new URLSearchParams({ on_conflict: 'data_date,step', select: 'run_id' })
  const response = await request(endpoint, {
    method: 'POST',
    headers: { apikey: secret, Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates,return=representation' },
    body: JSON.stringify({ data_date: date, step, run_id: runId, processing_complete: false, complete: false }),
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok) throw new Error('Could not reserve the SEO step (HTTP ' + response.status + ')')
  const inserted = await response.json()
  if (!Array.isArray(inserted) || inserted.length > 1 || (inserted.length === 1 && inserted[0].run_id !== runId)) {
    throw new Error('Unexpected return value from SEO step reservation')
  }
  return inserted.length === 1
}

async function main(mode, env) {
  if (mode === 'plan') {
    const createdAt = env.GITHUB_EVENT_NAME === 'schedule' && !env.STEP_INPUT ? await githubCreatedAt(env) : null
    const plan = planSeoRun({ event: env.GITHUB_EVENT_NAME, input: env.STEP_INPUT, site: env.SITE_INPUT,
      date: env.DATE_INPUT, cron: env.EVENT_SCHEDULE, fallback: env.SEO_FALLBACK === 'true', createdAt })
    output(plan)
    if (plan.automatic) {
      const rule = SEO_STEPS[plan.step]
      const when = malaysiaClock()
      const lines = [
        '### SEO 抓取排程（马来西亚时间）',
        '- 资料日期：' + plan.date,
        '- 计划：' + formatMinute(rule.minute) + '，新任务截止 ' + formatMinute(CUTOFF_MINUTE),
        '- 收到检查：' + when.date + ' ' + formatMinute(when.minute),
        '- 触发来源：' + (env.SEO_FALLBACK === 'true' ? 'Windows 补触发' : 'GitHub 定时'),
      ]
      if (!plan.eligible) lines.push('- 已跳过：触发日期或时间不在本轮允许窗口。')
      appendFileSync(env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n')
    }
    return
  }
  if (mode !== 'reserve') throw new Error('Invalid workflow scheduling command')
  const { DATA_DATE: date, STEP_INPUT: step } = env
  if (!insideWindow(malaysiaClock(), date, step, env.SEO_FALLBACK === 'true')) {
    output({ claimed: false })
    appendFileSync(env.GITHUB_STEP_SUMMARY, '- 已跳过：排队结束时已超出开始窗口。\n')
    return
  }
  const claimed = await reserveSeoStep({ url: env.NEXT_PUBLIC_SUPABASE_URL, secret: env.SUPABASE_SERVICE_ROLE_KEY,
    date, step, runId: env.GITHUB_RUN_ID })
  output({ claimed })
  const when = malaysiaClock()
  appendFileSync(env.GITHUB_STEP_SUMMARY, claimed
    ? '- 实际开始：' + when.date + ' ' + formatMinute(when.minute) + '\n'
    : '- 已跳过：当天这个步骤已有批次。\n')
}

if (import.meta.main) {
  main(process.argv[2], process.env).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
