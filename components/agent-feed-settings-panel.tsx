'use client'

import { useEffect, useState } from 'react'
import {
  AGENT_FEED_CATEGORIES, AGENT_FEED_DEFAULTS, AGENT_FEED_WORDS, AGENT_FEED_WORDS_LABELS,
  type AgentFeedCategory, type AgentFeedSettings, type AgentFeedWords,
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

  return (
    <section className="mt-10 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-7" aria-labelledby="agent-feed-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="agent-feed-title" className="text-lg font-semibold text-slate-950">奇心 Agent 取词接口</h2>
          <p className="mt-1 text-xs text-slate-500">
            接口地址 <code className="rounded bg-slate-100 px-1.5 py-0.5">/api/agent/reviewed-words</code>，奇心 Agent「取词来源」里加成 API 接口，用取词密钥。
            {updatedAt ? ` 上次保存 ${new Date(updatedAt).toLocaleString('zh-CN', { hour12: false })}` : ''}
          </p>
        </div>
      </div>

      <div className="mt-6 grid gap-5 md:grid-cols-2">
        <label className="block text-sm">
          <span className="font-medium text-slate-700">给哪些词</span>
          <select className={`${input} mt-1.5`} value={s.words} onChange={e => set({ words: e.target.value as AgentFeedWords })}>
            {AGENT_FEED_WORDS.map(w => <option key={w} value={w}>{AGENT_FEED_WORDS_LABELS[w]}</option>)}
          </select>
        </label>
        <fieldset className="text-sm">
          <legend className="font-medium text-slate-700">分类</legend>
          <div className="mt-1.5 flex h-9 items-center gap-5">
            {AGENT_FEED_CATEGORIES.map(c => (
              <label key={c} className="flex items-center gap-2"><input type="checkbox" checked={s.categories.includes(c)} onChange={() => toggleCategory(c)} />{c}</label>
            ))}
          </div>
        </fieldset>
        <div className="grid grid-cols-3 gap-3 md:col-span-2">
          <label className="block text-sm">
            <span className="font-medium text-slate-700">搜索量上限</span>
            <input className={`${input} mt-1.5`} type="number" min={1} placeholder="不限" value={maxVolume} onChange={e => setMaxVolume(e.target.value)} />
          </label>
          <label className="block text-sm">
            <span className="font-medium text-slate-700">至少几条链接</span>
            <input className={`${input} mt-1.5`} type="number" min={1} max={5} value={s.minLinks} onChange={e => set({ minLinks: Number(e.target.value) || 1 })} />
          </label>
          <label className="block text-sm">
            <span className="font-medium text-slate-700">每类一次最多几个词</span>
            <input className={`${input} mt-1.5`} type="number" min={1} max={1000} value={s.limit} onChange={e => set({ limit: Number(e.target.value) || 1000 })} />
          </label>
        </div>
        <fieldset className="text-sm">
          <legend className="font-medium text-slate-700">链接用哪些</legend>
          <div className="mt-1.5 flex flex-col gap-2">
            <label className="flex items-center gap-2"><input type="checkbox" checked={s.rankLinks} onChange={e => set({ rankLinks: e.target.checked, articleLinks: e.target.checked ? s.articleLinks : true })} />排名词的页面（带标题，先给）</label>
            <label className="flex items-center gap-2"><input type="checkbox" checked={s.articleLinks} onChange={e => set({ articleLinks: e.target.checked, rankLinks: e.target.checked ? s.rankLinks : true })} />竞品日收的文章页（没有标题）</label>
          </div>
        </fieldset>
        <label className="block text-sm">
          <span className="font-medium text-slate-700">不要的站点</span>
          <textarea className="mt-1.5 h-24 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-400" placeholder={'一行一个域名，例如\n333ttt.com'} value={sites} onChange={e => setSites(e.target.value)} />
          <span className="mt-1 block text-xs text-slate-500">这些站点（含子域名）的链接不给；去掉后链接不够的词也不给。</span>
        </label>
        {/* 负责人 2026-12-07：怕某个站被 K，竞品日收（昨日新增）里不用它的文章页做资料；排名页不受影响。 */}
        <label className="block text-sm">
          <span className="font-medium text-slate-700">竞品日收（昨日新增）不要的站点</span>
          <textarea className="mt-1.5 h-24 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-emerald-400" placeholder={'一行一个域名，例如\nabc.com'} value={articleSites} onChange={e => setArticleSites(e.target.value)} />
          <span className="mt-1 block text-xs text-slate-500">只去掉竞品日收文章页里这些站点（含子域名）的链接，排名词的页面照给。</span>
        </label>
      </div>

      <div className="mt-6 flex items-center justify-end gap-4">
        {note && <p role="status" className={`text-sm ${note.bad ? 'text-red-600' : 'text-emerald-700'}`}>{note.text}</p>}
        <button type="button" onClick={save} disabled={saving} className="h-9 rounded-lg bg-emerald-600 px-5 text-sm font-semibold text-white transition hover:bg-emerald-700 disabled:opacity-60">{saving ? '保存中…' : '保存'}</button>
      </div>
    </section>
  )
}
