'use client'

import { useEffect, useState } from 'react'
import SourceRulesEditor from '@/components/source-rules-editor'
import {
  AGENT_FEED_CATEGORIES, AGENT_FEED_DEFAULTS,
  type AgentFeedCategory, type AgentFeedSettings, type AgentFeedSource,
} from '@/lib/agent-feed-settings'

// 系统首页「奇心 Agent 取词接口」（负责人 2026-12-03）：奇心 Agent 只认标准格式的接口，给哪些词在这里调。
// 只给超管（super）看（负责人 2026-12-03；接口那边也会挡）。
const input = 'h-9 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 outline-none focus:border-emerald-400'

export default function AgentFeedSettingsPanel() {
  const [s, setS] = useState<AgentFeedSettings | null>(null)
  const [sites, setSites] = useState('')
  const [articleSites, setArticleSites] = useState('')
  const [maxVolume, setMaxVolume] = useState('')
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null)
  const [saving, setSaving] = useState(false)

  const apply = (next: AgentFeedSettings, at: string | null) => {
    setS(next)
    setSites(next.blockedSites.join('\n'))
    setArticleSites(next.articleBlockedSites.join('\n'))
    setMaxVolume(next.maxVolume == null ? '' : String(next.maxVolume))
    setUpdatedAt(at)
  }

  useEffect(() => {
    let alive = true
    fetch('/api/agent-feed-settings', { cache: 'no-store', credentials: 'same-origin' })
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || '读取设置失败'); return j })
      .then(j => { if (alive) apply(j.settings, j.updated_at) })
      .catch(e => { if (alive) { setNote({ text: e.message, bad: true }); apply({ ...AGENT_FEED_DEFAULTS }, null) } })
    return () => { alive = false }
  }, [])

  if (!s) return null
  const set = (patch: Partial<AgentFeedSettings>) => setS({ ...s, ...patch })
  const toggleCategory = (c: AgentFeedCategory) => {
    const next = s.categories.includes(c) ? s.categories.filter(x => x !== c) : [...s.categories, c]
    if (next.length) set({ categories: next })
  }

  function moveSource(index: number, direction: -1 | 1) {
    if (!s) return
    const target = index + direction
    if (target < 0 || target >= s.sources.length) return
    const sources = [...s.sources]
    const [source] = sources.splice(index, 1)
    sources.splice(target, 0, source)
    set({ sources })
  }

  function toggleSource(id: AgentFeedSource['id']) {
    if (!s) return
    set({ sources: s.sources.map(source => source.id === id ? { ...source, enabled: !source.enabled } : source) })
  }

  async function save() {
    if (!s) return
    setSaving(true); setNote(null)
    try {
      const r = await fetch('/api/agent-feed-settings', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...s, maxVolume: maxVolume.trim() === '' ? null : maxVolume, blockedSites: sites, articleBlockedSites: articleSites }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || '保存失败')
      apply(j.settings, j.updated_at)
      setNote({ text: '已保存，奇心 Agent 下一次取词（每小时一次）按新设置给词' })
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true })
    } finally {
      setSaving(false)
    }
  }

  const enabledCount = s.sources.filter(source => source.enabled).length
  const checkbox = 'size-4 accent-emerald-600'
  const field = 'block text-sm font-medium text-slate-700'
  const action = 'rounded-md border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:cursor-default disabled:border-transparent disabled:text-slate-300'
  const textarea = 'mt-2 min-h-24 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-emerald-500'

  return (
    <section className="mt-10 rounded-2xl border border-slate-200 bg-white shadow-sm" aria-labelledby="agent-feed-title">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-4 sm:px-6">
        <h2 id="agent-feed-title" className="text-lg font-semibold text-slate-950">奇心 Agent 取词接口</h2>
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer font-medium text-slate-700">接口地址</summary>
          <p className="mt-2"><code className="rounded bg-slate-100 px-2 py-1">/api/agent/reviewed-words</code></p>
        </details>
      </header>

      <div className="space-y-5 px-5 py-5 sm:px-6">
        <section aria-labelledby="agent-feed-sources-title">
          <div className="mb-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <h3 id="agent-feed-sources-title" className="text-sm font-semibold text-slate-900">取词来源</h3>
            <span className="text-xs tabular-nums text-slate-500">已启用 {enabledCount} 个</span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full min-w-[355px] text-left text-sm text-slate-700" aria-labelledby="agent-feed-sources-title">
              <thead className="bg-slate-50 text-xs text-slate-600">
                <tr><th scope="col" className="w-16 px-3 py-2.5">优先级</th><th scope="col" className="px-3 py-2.5">来源</th><th scope="col" className="w-16 px-3 py-2.5 text-center">启用</th><th scope="col" className="w-32 whitespace-nowrap px-3 py-2.5 text-right">排序</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {s.sources.map((source, index) => <tr key={source.id}>
                  <td className="px-3 py-2 tabular-nums text-slate-500">{index + 1}</td>
                  <td className="px-3 py-2 font-medium text-slate-800">{source.name}{source.kind === 'api' && <span className="ml-2 text-xs font-normal text-slate-500">API</span>}</td>
                  <td className="px-3 py-2 text-center"><input type="checkbox" className={checkbox} aria-label={'启用 ' + source.name} checked={source.enabled} onChange={() => toggleSource(source.id)} disabled={saving} /></td>
                  <td className="whitespace-nowrap px-3 py-2 text-right">
                    <button type="button" disabled={saving || index === 0} onClick={() => moveSource(index, -1)} aria-label={'上移 ' + source.name} className={action}>上移</button>
                    <button type="button" disabled={saving || index === s.sources.length - 1} onClick={() => moveSource(index, 1)} aria-label={'下移 ' + source.name} className={action + ' ml-1'}>下移</button>
                  </td>
                </tr>)}
                {s.sources.length === 0 && <tr><td colSpan={4} className="px-3 py-4 text-center text-sm text-slate-500">暂无来源</td></tr>}
              </tbody>
            </table>
          </div>
          <details className="mt-2 text-xs text-slate-500">
            <summary className="cursor-pointer">如何新增来源</summary>
            <p className="mt-1.5">在 Supabase 的 <code>agent_word_sources</code> 表新增一行，刷新本页后排序和启用。</p>
          </details>
        </section>

        <section className="rounded-xl border border-slate-200 bg-slate-50/70 p-4" aria-labelledby="agent-feed-rules-title">
          <h3 id="agent-feed-rules-title" className="mb-3 text-sm font-semibold text-slate-900">取词条件</h3>
          <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 lg:grid-cols-4">
            <fieldset className="text-sm text-slate-700">
              <legend className="font-medium">分类</legend>
              <div className="mt-2 flex h-9 flex-wrap items-center gap-x-4">
                {AGENT_FEED_CATEGORIES.map(c => <label key={c} className="inline-flex items-center gap-1.5"><input type="checkbox" className={checkbox} checked={s.categories.includes(c)} onChange={() => toggleCategory(c)} disabled={saving} />{c}</label>)}
              </div>
            </fieldset>
            <label className={field}>
              搜索量上限
              <input className={input + ' mt-2'} type="number" min={1} placeholder="不限" value={maxVolume} onChange={e => setMaxVolume(e.target.value)} disabled={saving} />
            </label>
            <label className={field}>
              最少链接数
              <input className={input + ' mt-2'} type="number" min={1} max={5} value={s.minLinks} onChange={e => set({ minLinks: Number(e.target.value) || 1 })} disabled={saving} />
            </label>
            <label className={field}>
              每类单次上限
              <input className={input + ' mt-2'} type="number" min={1} step={1} value={s.limit} onChange={e => set({ limit: Number(e.target.value) || 1000 })} disabled={saving} />
            </label>
          </div>
        </section>

        <details className="rounded-xl border border-slate-200">
          <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-50">链接来源与排除站点</summary>
          <div className="space-y-4 border-t border-slate-100 px-4 py-4">
            <fieldset className="text-sm text-slate-700">
              <legend className="font-medium">可用链接</legend>
              <div className="mt-2 flex flex-wrap gap-x-5 gap-y-2">
                <label className="inline-flex items-center gap-2"><input type="checkbox" className={checkbox} checked={s.rankLinks} onChange={e => set({ rankLinks: e.target.checked, articleLinks: e.target.checked ? s.articleLinks : true })} disabled={saving} />排名词页面</label>
                <label className="inline-flex items-center gap-2"><input type="checkbox" className={checkbox} checked={s.articleLinks} onChange={e => set({ articleLinks: e.target.checked, rankLinks: e.target.checked ? s.rankLinks : true })} disabled={saving} />竞品日收文章页</label>
              </div>
            </fieldset>
            <div className="grid gap-4 md:grid-cols-2">
              <label className={field}>
                不要的站点
                <textarea className={textarea} placeholder="一行一个域名" value={sites} onChange={e => setSites(e.target.value)} disabled={saving} />
                <span className="mt-1 block text-xs font-normal text-slate-500">排除这些站点和子域名的全部链接。</span>
              </label>
              <label className={field}>
                仅竞品日收排除的站点
                <textarea className={textarea} placeholder="一行一个域名" value={articleSites} onChange={e => setArticleSites(e.target.value)} disabled={saving} />
                <span className="mt-1 block text-xs font-normal text-slate-500">只过滤日收文章页，仍可使用排名页。</span>
              </label>
            </div>
          </div>
        </details>
        <SourceRulesEditor />
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 sm:px-6">
        <div className="text-xs text-slate-500">
          {note ? <p role="status" className={note.bad ? 'text-red-600' : 'text-emerald-700'}>{note.text}</p>
            : updatedAt ? '上次保存 ' + new Date(updatedAt).toLocaleString('zh-CN', { hour12: false, timeZone: 'Asia/Kuala_Lumpur' }) : null}
        </div>
        <button type="button" onClick={save} disabled={saving} className="ml-auto h-9 rounded-lg bg-emerald-600 px-4 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-60">{saving ? '保存中…' : '保存设置'}</button>
      </footer>
    </section>
  )
}
