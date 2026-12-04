export const SEO_STEPS = {
  keywords: { minute: 5, cron: '5 16 * * *', label: '关键词' },
  weight: { minute: 30, cron: '30 16 * * *', label: '权重与收录数' },
  rank: { minute: 90, cron: '30 17 * * *', label: '排名波动' },
  'rank-title': { minute: 150, cron: '30 18 * * *', label: '排名标题' },
  'index-pages': { minute: 210, cron: '30 19 * * *', label: '收录页面' },
}
export const BACKUP_DELAY = 30
export const REPORT_MINUTE = 8 * 60 + 30
export const CUTOFF_MINUTE = 9 * 60

export function malaysiaClock(value = Date.now()) {
  const local = new Date(new Date(value).getTime() + 8 * 3600000)
  return { date: local.toISOString().slice(0, 10), minute: local.getUTCHours() * 60 + local.getUTCMinutes() }
}

export function formatMinute(minute) {
  return [Math.floor(minute / 60), minute % 60].map(value => String(value).padStart(2, '0')).join(':')
}

export function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value || '')) return false
  const parsed = new Date(value + 'T00:00:00Z')
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

export function insideWindow(clock, date, step, fallback = false) {
  const rule = Object.hasOwn(SEO_STEPS, step) && SEO_STEPS[step]
  return Boolean(rule && clock.date === date && clock.minute >= rule.minute + (fallback ? BACKUP_DELAY : 0)
    && clock.minute < CUTOFF_MINUTE)
}

/** @param {{ event: string, input?: string, site?: string, date?: string, cron?: string, fallback?: boolean, createdAt?: string | number | null }} trigger */
export function planSeoRun({ event, input, site, date, cron, fallback, createdAt }, now = Date.now()) {
  const clock = malaysiaClock(now)
  const scheduled = event === 'schedule' && !input
  if (!scheduled && !fallback) {
    const step = input || 'all'
    if (!Object.hasOwn(SEO_STEPS, step) && !['all', 'tracking'].includes(step)) throw new Error('Invalid crawl step')
    if (date && !validDate(date)) throw new Error('Invalid data date')
    return { step, date: date || clock.date, eligible: true, automatic: false }
  }

  if (scheduled) {
    const step = Object.keys(SEO_STEPS).find(key => SEO_STEPS[key].cron === cron)
    if (!step || !createdAt) throw new Error('Missing scheduled SEO step or GitHub creation time')
    const requested = malaysiaClock(createdAt)
    return {
      step, date: requested.date, automatic: true,
      eligible: insideWindow(requested, requested.date, step) && insideWindow(clock, requested.date, step),
    }
  }

  if (event !== 'workflow_dispatch' || site || !Object.hasOwn(SEO_STEPS, input) || !validDate(date)) {
    throw new Error('Windows fallback requires a dated full batch for one SEO step')
  }
  return { step: input, date, eligible: insideWindow(clock, date, input, true), automatic: true }
}

export const SEO_JOB_STEPS = {
  admitted: 'SEO batch admitted',
  complete: 'SEO data complete',
  partial: 'SEO data partial',
}

export function matchingSeoRun(run, date) {
  if (malaysiaClock(run.created_at).date !== date) return null
  if (run.event === 'schedule') {
    return Object.keys(SEO_STEPS).find(step => run.display_title === 'SEO scheduled / ' + step) ?? null
  }
  if (run.event === 'workflow_dispatch') {
    return Object.keys(SEO_STEPS).find(step => run.display_title === 'SEO Windows / ' + step + ' / ' + date) ?? null
  }
  return null
}

export function seoRunStatus(run, jobs) {
  const steps = jobs.flatMap(job => job.steps ?? [])
  const succeeded = name => steps.some(step => step.name === name && step.conclusion === 'success')
  if (succeeded(SEO_JOB_STEPS.complete)) return { state: 'complete', started: true, id: run.id }
  if (succeeded(SEO_JOB_STEPS.partial)) return { state: 'partial', started: true, id: run.id }
  const admitted = succeeded(SEO_JOB_STEPS.admitted)
  if (run.status !== 'completed') {
    const crawlHasStarted = steps.some(step => (step.name === 'Run crawl' || step.name === 'Run immediate retry')
      && (step.status === 'in_progress' || (step.status === 'completed' && step.conclusion !== 'skipped')))
    return { state: crawlHasStarted ? 'running' : 'queued', started: admitted || crawlHasStarted, id: run.id }
  }
  return { state: run.conclusion === 'success' && !admitted ? 'skipped' : 'failed', started: admitted, id: run.id }
}

const STATUS_PRIORITY = ['complete', 'partial', 'running', 'queued', 'failed', 'skipped']

export function pickSeoStatus(runs) {
  return [...runs].sort((a, b) =>
    Number(b.started) - Number(a.started)
    || STATUS_PRIORITY.indexOf(a.state) - STATUS_PRIORITY.indexOf(b.state)
    || b.id - a.id
  )[0] ?? { state: 'missing', started: false }
}
