'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { SimplePagination } from '@/components/simple-pagination'
import {
  APP_SUBCATEGORIES,
  GAME_SUBCATEGORIES,
  KEYWORD_PRIMARY_CATEGORIES,
  subcategoriesFor,
  type KeywordClassificationStatus,
  type KeywordPrimaryCategory,
} from '@/lib/keyword-classification'
import { buildExportCsv, type ExportRow } from '@/lib/keyword-rank-pages-csv'
import { REVIEW_LABELS, REVIEW_STATUSES, type ReviewStatus } from '@/lib/word-review-status'

// 词库审核（负责人 2026-12-03，原来的「词库补充」）：审核词能不能做、是什么类别。不再按站点补充。
// 待审核：选好大类（小类可不选）点「确认」＝能做；不能做点「标记问题」写原因。
// 有问题：有人再看，能做的点「捞回来做」。能做的游戏 / 应用词交给奇心 Agent（带链接）。

type Row = {
  keyword: string
  volume: number
  content_category: KeywordPrimaryCategory | null
  content_subcategory: string | null
  classification_status: KeywordClassificationStatus
  review_status: ReviewStatus
  review_note: string | null
  review_at: string | null
  link_count: number
}

type SummaryRow = {
  category: string
  subcategory: string | null
  status: KeywordClassificationStatus
  source: 'ai' | 'codex' | 'manual' | null
  keyword_count: number
  total_volume: number
  rising_count: number
}

type Draft = { category: KeywordPrimaryCategory | ''; subcategory: string }

const CARD_ORDER = ['待分类', ...KEYWORD_PRIMARY_CATEGORIES] as const
const CARD_STYLE: Record<string, string> = {
  待分类: 'border-amber-200 bg-amber-50/60',
  游戏: 'border-violet-200 bg-violet-50/60',
  应用: 'border-blue-200 bg-blue-50/60',
  专题: 'border-pink-200 bg-pink-50/60',
  资讯: 'border-cyan-200 bg-cyan-50/60',
  排行榜: 'border-orange-200 bg-orange-50/60',
  '-': 'border-slate-200 bg-slate-50',
}

function formatNumber(value: number) {
  return Number(value || 0).toLocaleString('zh-CN')
}

// 导出词和链接（2026-11-20）：按页读提前算好的「词 → 竞品下载站页面」表，在浏览器里拼成 CSV 下载。
function WordLinksExport() {
  const [maxVolume, setMaxVolume] = useState('1000')
  const [progress, setProgress] = useState('')
  const [note, setNote] = useState('')
  const [failure, setFailure] = useState('')

  async function run() {
    const limit = Number.parseInt(maxVolume, 10)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100000) { setFailure('搜索量上限要填 1～100000'); return }
    setFailure(''); setNote(''); setProgress('正在读取…')
    try {
      const rows: ExportRow[] = []
      let offset = 0, total = 0, refreshedAt: string | null = null
      for (let guard = 0; guard < 1000; guard++) {
        const response = await fetch(`/api/keyword-rank-pages?offset=${offset}&maxVolume=${limit}`, { cache: 'no-store' })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || '导出失败')
        rows.push(...data.rows)
        total = data.total
        if (data.refreshedAt && (!refreshedAt || data.refreshedAt > refreshedAt)) refreshedAt = data.refreshedAt
        setProgress(`已读取 ${formatNumber(rows.length)} / ${formatNumber(total)} 个词…`)
        if (data.end) break
        offset = data.nextOffset
      }
      const link = document.createElement('a')
      link.href = URL.createObjectURL(new Blob([buildExportCsv(rows)], { type: 'text/csv;charset=utf-8' }))
      link.download = `词和链接-搜索量${limit}以下-${new Date().toISOString().slice(0, 10)}.csv`
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000)
      const withLinks = rows.filter(row => row.pageCount > 0).length
      setNote(`已导出 ${formatNumber(rows.length)} 个词，其中有链接的 ${formatNumber(withLinks)} 个${refreshedAt ? `；资料更新于 ${new Date(refreshedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Kuala_Lumpur' })}` : ''}`)
    } catch (reason) {
      setFailure(reason instanceof Error ? reason.message : '导出失败')
    } finally {
      setProgress('')
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <label className="flex items-center gap-1.5 text-sm text-slate-600">
          搜索量上限
          <input type="number" min={1} max={100000} value={maxVolume} onChange={event => setMaxVolume(event.target.value)} disabled={Boolean(progress)} className="min-h-11 w-24 rounded-lg border border-slate-200 px-2 text-sm tabular-nums focus:border-emerald-500 focus:outline-none" />
        </label>
        <button type="button" onClick={run} disabled={Boolean(progress)} className="btn-secondary min-h-11 px-4 disabled:opacity-40">{progress ? '导出中…' : '导出词和链接'}</button>
      </div>
      <p aria-live="polite" className={`max-w-md text-right text-xs ${failure ? 'text-red-600' : 'text-slate-500'}`}>
        {failure || progress || note || '已确认的游戏/应用词，每个词最多 5 个竞品下载站链接和标题（最近 30 天排名，每天排名抓取后更新）；不含搜索量'}
      </p>
    </div>
  )
}

const TAB_HINT: Record<ReviewStatus, string> = {
  pending: '选好一级分类（二级可不选），能做就点「确认」，不能做点「标记问题」写原因。',
  ok: '已确认能做的词。游戏和应用词会带着链接交给奇心 Agent；发现不对可以改成有问题。',
  issue: '标记了问题、暂时不做的词。看过觉得能做，选好分类点「捞回来做」。',
}
const BTN = 'inline-flex h-8 min-h-0 items-center justify-center whitespace-nowrap rounded-md px-2.5 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50'

export function KeywordClassificationClient({ canDelete, canExport = false }: { canDelete: boolean; canExport?: boolean }) {
  const [items, setItems] = useState<Row[]>([])
  const [summary, setSummary] = useState<SummaryRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [review, setReview] = useState<ReviewStatus>('pending')
  const [linkedOnly, setLinkedOnly] = useState(true)
  const [category, setCategory] = useState('')
  const [subcategory, setSubcategory] = useState('')
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [deleting, setDeleting] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [selectedKeywords, setSelectedKeywords] = useState<Set<string>>(new Set())
  const pageSize = 50

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ page: String(page), pageSize: String(pageSize), review, linked: linkedOnly ? '1' : '0' })
      if (category) params.set('category', category)
      if (subcategory) params.set('subcategory', subcategory)
      if (search) params.set('q', search)
      const response = await fetch(`/api/keyword-classification?${params}`, { cache: 'no-store' })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || '词库审核资料读取失败')
      const rows = (body.items ?? []) as Row[]
      setItems(rows)
      setSelectedKeywords(new Set())
      setSummary((body.summary ?? []) as SummaryRow[])
      setTotal(Number(body.total) || 0)
      setDrafts(Object.fromEntries(rows.map(row => [row.keyword, {
        category: row.content_category ?? '',
        subcategory: row.content_subcategory ?? '',
      }])))
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '词库审核资料读取失败')
    } finally {
      setLoading(false)
    }
  }, [category, linkedOnly, page, review, search, subcategory])

  useEffect(() => { void load() }, [load])

  const primarySummary = useMemo(() => {
    const totals = new Map<string, SummaryRow>()
    for (const row of summary) {
      const current = totals.get(row.category) ?? { category: row.category, subcategory: null, status: row.status, source: row.source, keyword_count: 0, total_volume: 0, rising_count: 0 }
      current.keyword_count += Number(row.keyword_count) || 0
      current.total_volume += Number(row.total_volume) || 0
      current.rising_count += Number(row.rising_count) || 0
      totals.set(row.category, current)
    }
    return totals
  }, [summary])

  const selectedCategory = (category === '游戏' || category === '应用') ? category : ''
  const availableSubcategories = selectedCategory === '游戏'
    ? GAME_SUBCATEGORIES
    : selectedCategory === '应用'
      ? APP_SUBCATEGORIES
      : category === ''
        ? Array.from(new Set([...GAME_SUBCATEGORIES, ...APP_SUBCATEGORIES]))
        : []

  function chooseTab(value: ReviewStatus) {
    setReview(value)
    setPage(0)
    setNotice('')
  }

  function chooseCard(value: string) {
    setPage(0)
    setSubcategory('')
    setCategory(current => current === value ? '' : value)
  }

  function updateDraft(keyword: string, next: Partial<Draft>) {
    setDrafts(current => {
      const previous = current[keyword] ?? { category: '', subcategory: '' }
      const merged = { ...previous, ...next }
      if (next.category !== undefined && next.category !== previous.category) merged.subcategory = ''
      return { ...current, [keyword]: merged }
    })
  }

  function toggleKeyword(keyword: string) {
    setSelectedKeywords(current => {
      const next = new Set(current)
      if (next.has(keyword)) next.delete(keyword)
      else next.add(keyword)
      return next
    })
  }

  function toggleAllKeywords() {
    setSelectedKeywords(items.length > 0 && items.every(row => selectedKeywords.has(row.keyword))
      ? new Set()
      : new Set(items.map(row => row.keyword)))
  }

  async function send(body: unknown, failure: string, done: string) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      const response = await fetch('/api/keyword-classification', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || failure)
      setNotice(done)
      await load()
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : failure)
    } finally {
      setSaving(false)
    }
  }

  // 确认＝能做：带上页面上选的分类。没选一级分类的不让确认。
  async function approve(keywords: string[]) {
    const missing = keywords.filter(keyword => !drafts[keyword]?.category)
    if (missing.length) { setError(`请先给「${missing.slice(0, 3).join('、')}」${missing.length > 3 ? `等 ${missing.length} 个词` : ''}选一级分类`); return }
    const list = keywords.map(keyword => ({ keyword, category: drafts[keyword].category, subcategory: drafts[keyword].subcategory }))
    await send({ action: 'approve', items: list }, '确认失败', `已确认 ${list.length} 个词能做`)
  }

  async function markIssue(keywords: string[]) {
    if (keywords.length === 0) return
    const note = window.prompt(`标记 ${keywords.length} 个词有问题，写一下原因（可以不写）：`, '')
    if (note === null) return
    await send({ action: 'issue', keywords, note }, '标记问题失败', `已把 ${keywords.length} 个词标为有问题`)
  }

  async function removeKeyword(row: Row) {
    if (!canDelete || deleting || row.review_status !== 'issue') return
    if (!window.confirm(`确定永久删除“${row.keyword}”吗？删除后会加入排除名单，后续抓取也不会重新入库。`)) return
    setDeleting(row.keyword)
    setError('')
    try {
      const response = await fetch('/api/keyword-classification', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ keyword: row.keyword }),
      })
      const body = await response.json()
      if (!response.ok) throw new Error(body.error || '删除失败')
      await load()
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : '删除失败')
    } finally {
      setDeleting('')
    }
  }

  const selected = [...selectedKeywords]
  const approveLabel = review === 'issue' ? '捞回来做' : review === 'ok' ? '保存分类' : '确认'
  const columns = review === 'issue' ? 8 : 7

  return (
    <div className="p-6">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-950">词库审核</h1>
          <p className="mt-1 text-sm text-slate-500">审核词能不能做、是什么类别。能做的游戏和应用词会带着链接交给奇心 Agent。</p>
        </div>
        {canExport && <WordLinksExport />}
      </div>

      {error && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{notice}</div>}

      <div role="tablist" aria-label="审核状态" className="mb-4 flex flex-wrap gap-2">
        {REVIEW_STATUSES.map(value => (
          <button key={value} type="button" role="tab" aria-selected={review === value} onClick={() => chooseTab(value)} className={`inline-flex h-9 items-center rounded-lg border px-4 text-sm font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500 ${review === value ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'}`}>
            {REVIEW_LABELS[value]}{review === value && !loading ? ` · ${formatNumber(total)}` : ''}
          </button>
        ))}
      </div>
      <p className="mb-4 text-sm text-slate-500">{TAB_HINT[review]}</p>

      <section aria-label="分类总览" className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-7">
        {CARD_ORDER.map(name => {
          const item = primarySummary.get(name)
          return (
            <button key={name} type="button" onClick={() => chooseCard(name)} className={`rounded-xl border p-3 text-left transition hover:-translate-y-0.5 hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${CARD_STYLE[name]} ${category === name ? 'ring-2 ring-emerald-500 ring-offset-1' : ''}`}>
              <span className="text-sm font-semibold text-slate-800">{name === '-' ? '未能判断' : name}</span>
              <span className="mt-2 block text-xl font-bold tabular-nums text-slate-950">{formatNumber(item?.keyword_count ?? 0)}</span>
              <span className="mt-1 block text-[11px] text-slate-500">全库 · 总量 {formatNumber(item?.total_volume ?? 0)}</span>
            </button>
          )
        })}
      </section>

      <section className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-slate-50/70 px-4 py-3">
          <select aria-label="一级分类" value={category} onChange={event => { setCategory(event.target.value); setSubcategory(''); setPage(0) }} className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 focus:border-emerald-500 focus:outline-none">
            <option value="">一级分类</option>
            <option value="待分类">待分类</option>
            {KEYWORD_PRIMARY_CATEGORIES.map(value => <option key={value} value={value}>{value === '-' ? '未能判断' : value}</option>)}
          </select>
          <select aria-label="二级分类" value={subcategory} disabled={availableSubcategories.length === 0} onChange={event => { setSubcategory(event.target.value); setPage(0) }} className="h-9 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700 focus:border-emerald-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400">
            <option value="">{availableSubcategories.length > 0 ? '二级分类' : '无二级分类'}</option>
            {availableSubcategories.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
          <label className="inline-flex h-9 items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-700">
            <input type="checkbox" checked={linkedOnly} onChange={event => { setLinkedOnly(event.target.checked); setPage(0) }} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" />
            只看有链接的
          </label>
          <form onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setPage(0) }} className="flex h-9 min-w-[220px] basis-[280px] grow items-stretch gap-2 xl:max-w-[420px]">
            <input aria-label="搜索关键词" value={query} onChange={event => setQuery(event.target.value)} placeholder="输入关键词…" className="h-9 min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-3 text-sm outline-none focus:ring-2 focus:ring-green-500" />
            <button type="submit" disabled={loading} className="inline-flex h-9 min-h-0 shrink-0 items-center justify-center rounded-lg bg-green-500 px-4 text-sm font-medium text-white transition-colors hover:bg-green-600 focus:outline-none focus:ring-2 focus:ring-green-500 focus:ring-offset-1 disabled:opacity-50">{loading ? '查询中...' : '查询'}</button>
          </form>
          {review !== 'ok' && <button type="button" disabled={saving || selected.length === 0} onClick={() => void approve(selected)} className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-emerald-600 px-3 text-sm font-medium text-white hover:bg-emerald-700 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-40">{review === 'issue' ? '批量捞回来做' : '批量确认'}</button>}
          {review !== 'issue' && <button type="button" disabled={saving || selected.length === 0} onClick={() => void markIssue(selected)} className="inline-flex h-9 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-amber-200 bg-amber-50 px-3 text-sm font-medium text-amber-700 hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-500 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-40">批量标记问题</button>}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[1050px] table-fixed" aria-label="词库审核列表">
            <colgroup><col className="w-12" /><col className="w-60" /><col className="w-24" /><col className="w-20" /><col className="w-32" /><col className="w-40" />{review === 'issue' && <col />}<col className={canDelete && review === 'issue' ? 'w-56' : 'w-44'} /></colgroup>
            <thead className="bg-slate-50"><tr>
              <th className="table-th"><input type="checkbox" aria-label="全选当前页" checked={items.length > 0 && items.every(row => selectedKeywords.has(row.keyword))} onChange={toggleAllKeywords} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" /></th>
              <th className="table-th">关键词</th><th className="table-th text-right">搜索量</th><th className="table-th text-right" title="排名词页面链接数">链接</th><th className="table-th">一级分类</th><th className="table-th">二级分类</th>
              {review === 'issue' && <th className="table-th">问题</th>}
              <th className="table-th text-right">操作</th>
            </tr></thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? <tr><td colSpan={columns} className="px-4 py-16 text-center text-sm text-slate-400">正在读取…</td></tr> : items.length === 0 ? <tr><td colSpan={columns} className="px-4 py-16 text-center text-sm text-slate-400">当前筛选下没有词</td></tr> : items.map(row => {
                const draft = drafts[row.keyword] ?? { category: '', subcategory: '' }
                const subOptions = subcategoriesFor(draft.category)
                const changed = draft.category !== (row.content_category ?? '') || draft.subcategory !== (row.content_subcategory ?? '')
                return <tr key={row.keyword} className={selectedKeywords.has(row.keyword) ? 'bg-emerald-50/60 hover:bg-emerald-50/80' : 'hover:bg-slate-50/70'}>
                  <td className="table-td align-middle"><input type="checkbox" aria-label={`选择 ${row.keyword}`} checked={selectedKeywords.has(row.keyword)} onChange={() => toggleKeyword(row.keyword)} className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500" /></td>
                  <td className="table-td align-middle"><span className="block truncate font-medium text-slate-900" title={row.keyword}>{row.keyword}</span></td>
                  <td className="table-td align-middle text-right font-semibold tabular-nums text-slate-800">{formatNumber(row.volume)}</td>
                  <td className="table-td align-middle text-right tabular-nums text-slate-600">{row.link_count || <span className="text-slate-300">0</span>}</td>
                  <td className="table-td align-middle"><select aria-label={`${row.keyword}一级分类`} value={draft.category} onChange={event => updateDraft(row.keyword, { category: event.target.value as KeywordPrimaryCategory | '' })} className="h-8 w-full rounded-md border border-slate-200 bg-white px-2 text-xs focus:border-emerald-500 focus:outline-none"><option value="">请选择</option>{KEYWORD_PRIMARY_CATEGORIES.map(value => <option key={value} value={value}>{value === '-' ? '未能判断' : value}</option>)}</select></td>
                  <td className="table-td align-middle">{subOptions.length > 0 ? <select aria-label={`${row.keyword}二级分类`} value={draft.subcategory} onChange={event => updateDraft(row.keyword, { subcategory: event.target.value })} className="h-8 w-full rounded-md border border-slate-200 bg-white px-2 text-xs focus:border-emerald-500 focus:outline-none"><option value="">不选</option>{subOptions.map(value => <option key={value} value={value}>{value}</option>)}</select> : <span className="text-slate-300">—</span>}</td>
                  {review === 'issue' && <td className="table-td align-middle"><span className="block truncate text-sm text-amber-700" title={row.review_note ?? ''}>{row.review_note || '—'}</span></td>}
                  <td className="table-td align-middle text-right"><span className="inline-flex items-center justify-end gap-1.5">
                    {(review !== 'ok' || changed) && <button type="button" disabled={saving || deleting === row.keyword} onClick={() => void approve([row.keyword])} className={`${BTN} bg-emerald-600 text-white hover:bg-emerald-700 focus:ring-emerald-500`}>{approveLabel}</button>}
                    {review !== 'issue' && <button type="button" disabled={saving || deleting === row.keyword} onClick={() => void markIssue([row.keyword])} className={`${BTN} border border-amber-200 bg-amber-50 text-amber-700 hover:bg-amber-100 focus:ring-amber-500`}>标记问题</button>}
                    {canDelete && review === 'issue' && <button type="button" disabled={Boolean(deleting) || saving} onClick={() => void removeKeyword(row)} className={`${BTN} border border-red-200 bg-white text-red-600 hover:bg-red-50 focus:ring-red-500`}>{deleting === row.keyword ? '删除中' : '永久删除'}</button>}
                  </span></td>
                </tr>
              })}
            </tbody>
          </table>
        </div>

        <SimplePagination page={page} total={total} pageSize={pageSize} disabled={loading} onChange={setPage} />
      </section>
    </div>
  )
}
