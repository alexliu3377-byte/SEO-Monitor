'use client'

import { useEffect, useState } from 'react'
import {
  cleanRule, RULE_ACTION_LABELS, RULE_ACTIONS, RULE_TYPE_LABELS, RULE_TYPES, ruleFor, ruleMatches,
  type RuleAction, type RuleType, type SourceRule,
} from '@/lib/source-rules'

const PLACEHOLDER: Record<RuleType, string> = { domain: 'pc.a.com', path: 'a.com/pc/', regex: '^https?://www\\.a\\.com/soft/\\d+\\.html' }

// 链接过滤规则（负责人 2026-12-30）：新增、编辑、启停、删除、测试。改完点「保存规则」才生效；测试按表里现在的内容算，不用先保存。
export default function SourceRulesEditor() {
  const [rules, setRules] = useState<SourceRule[] | null>(null)
  const [updatedAt, setUpdatedAt] = useState<string | null>(null)
  const [saved, setSaved] = useState('')
  const [urls, setUrls] = useState('')
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null)
  const [saving, setSaving] = useState(false)

  const apply = (list: SourceRule[], at: string | null) => { setRules(list); setSaved(JSON.stringify(list)); setUpdatedAt(at) }
  useEffect(() => {
    let alive = true
    fetch('/api/agent-source-rules', { cache: 'no-store', credentials: 'same-origin' })
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || '读取规则失败'); return j })
      .then(j => { if (alive) apply(j.rules, j.updated_at) })
      .catch(e => { if (alive) setNote({ text: e.message, bad: true }) })
    return () => { alive = false }
  }, [])

  const edit = (id: string, patch: Partial<SourceRule>) => setRules(list => list && list.map(r => r.id === id ? { ...r, ...patch } : r))
  const add = () => setRules(list => list && [...list, { id: `r-${Date.now().toString(36)}`, on: false, type: 'path', value: '', action: 'block', note: '' }])

  async function save() {
    if (!rules) return
    setSaving(true); setNote(null)
    try {
      const r = await fetch('/api/agent-source-rules', {
        method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rules, updated_at: updatedAt }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || '保存失败')
      apply(j.rules, j.updated_at)
      setNote({ text: '规则已保存' })
    } catch (e) {
      setNote({ text: (e as Error).message, bad: true })
    } finally {
      setSaving(false)
    }
  }

  const control = 'h-8 rounded-md border border-slate-200 bg-white px-2 text-sm outline-none focus:border-emerald-500'
  const ready = (rules ?? []).flatMap(r => { const c = cleanRule(r); return 'rule' in c ? [c.rule] : [] })
  const tests = urls.split('\n').map(u => u.trim()).filter(Boolean).slice(0, 50).map(url => {
    const hit = ruleFor(url, ready)
    return { url, hit, off: hit ? [] : ready.filter(r => !r.on && ruleMatches(r, url)) }
  })

  return (
    <details className="rounded-xl border border-slate-200">
      <summary className="cursor-pointer rounded-xl px-4 py-3 text-sm font-semibold text-slate-900 hover:bg-slate-50">
        链接过滤规则{rules && <span className="ml-2 text-xs font-normal tabular-nums text-slate-500">启用 {rules.filter(r => r.on).length} / {rules.length}</span>}
      </summary>
      <div className="space-y-4 border-t border-slate-100 px-4 py-4">
        {rules && <>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full min-w-[720px] text-left text-sm text-slate-700" aria-label="链接过滤规则">
              <thead className="bg-slate-50 text-xs text-slate-600">
                <tr><th scope="col" className="w-12 px-3 py-2">启用</th><th scope="col" className="w-20 px-1 py-2">类型</th><th scope="col" className="px-1 py-2">内容</th><th scope="col" className="w-28 px-1 py-2">处理</th><th scope="col" className="w-56 px-1 py-2">备注</th><th scope="col" className="w-14 px-3 py-2"><span className="sr-only">删除</span></th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rules.map((r, i) => {
                  const c = r.value.trim() ? cleanRule(r) : null
                  const error = c && 'error' in c ? c.error : null
                  const name = `第 ${i + 1} 条`
                  return <tr key={r.id} className="align-top">
                    <td className="px-3 py-1.5"><input type="checkbox" className="mt-2 size-4 accent-emerald-600" aria-label={`${name} 启用`} checked={r.on} disabled={saving} onChange={e => edit(r.id, { on: e.target.checked })} /></td>
                    <td className="px-1 py-1.5"><select className={control} aria-label={`${name} 类型`} value={r.type} disabled={saving} onChange={e => edit(r.id, { type: e.target.value as RuleType })}>{RULE_TYPES.map(t => <option key={t} value={t}>{RULE_TYPE_LABELS[t]}</option>)}</select></td>
                    <td className="px-1 py-1.5">
                      <input className={`${control} w-full ${error ? 'border-red-400' : ''}`} aria-label={`${name} 内容`} placeholder={PLACEHOLDER[r.type]} value={r.value} disabled={saving} onChange={e => edit(r.id, { value: e.target.value })} />
                      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
                    </td>
                    <td className="px-1 py-1.5"><select className={control} aria-label={`${name} 处理`} value={r.action} disabled={saving} onChange={e => edit(r.id, { action: e.target.value as RuleAction })}>{RULE_ACTIONS.map(a => <option key={a} value={a}>{RULE_ACTION_LABELS[a]}</option>)}</select></td>
                    <td className="px-1 py-1.5"><input className={`${control} w-full`} aria-label={`${name} 备注`} maxLength={100} value={r.note} disabled={saving} onChange={e => edit(r.id, { note: e.target.value })} /></td>
                    <td className="px-3 py-1.5"><button type="button" className="mt-1 text-xs text-slate-500 hover:text-red-600" aria-label={`删除 ${name}`} disabled={saving} onClick={() => setRules(rules.filter(x => x.id !== r.id))}>删除</button></td>
                  </tr>
                })}
                {!rules.length && <tr><td colSpan={6} className="px-3 py-4 text-center text-slate-500">暂无规则</td></tr>}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" onClick={add} disabled={saving} className="h-8 rounded-md border border-slate-200 px-3 text-sm text-slate-700 hover:bg-slate-50">新增规则</button>
            <button type="button" onClick={save} disabled={saving || JSON.stringify(rules) === saved} className="h-8 rounded-md bg-emerald-600 px-3 text-sm font-semibold text-white hover:bg-emerald-700 disabled:opacity-50">{saving ? '保存中…' : '保存规则'}</button>
          </div>
          <label className="block text-sm font-medium text-slate-700">
            测试网址
            <textarea className="mt-2 min-h-20 w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm font-normal outline-none focus:border-emerald-500" placeholder="一行一个网址" value={urls} onChange={e => setUrls(e.target.value)} />
          </label>
          {tests.length > 0 && <ul className="space-y-1 text-xs" aria-label="测试结果">
            {tests.map((t, i) => <li key={i} className="flex flex-wrap gap-x-3">
              <span className={t.hit ? (t.hit.action === 'block' ? 'font-semibold text-red-600' : 'font-semibold text-amber-700') : 'font-semibold text-emerald-700'}>{t.hit ? RULE_ACTION_LABELS[t.hit.action] : '可以用'}</span>
              <span className="break-all text-slate-700">{t.url}</span>
              {t.hit && <span className="text-slate-500">第 {rules.findIndex(r => r.id === t.hit!.id) + 1} 条</span>}
              {t.off.length > 0 && <span className="text-slate-500">第 {t.off.map(r => rules.findIndex(x => x.id === r.id) + 1).join('、')} 条符合，没启用</span>}
            </li>)}
          </ul>}
        </>}
        {note && <p role="status" className={`text-xs ${note.bad ? 'text-red-600' : 'text-emerald-700'}`}>{note.text}</p>}
      </div>
    </details>
  )
}
