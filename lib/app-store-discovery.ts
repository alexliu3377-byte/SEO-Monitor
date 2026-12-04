import type { AppStoreChart } from './app-store'

import { APP_STORE_DISCOVERY_COUNTRY } from './app-market-policy'

export const APP_STORE_DISCOVERY_CHARTS: AppStoreChart[] = ['top-free', 'top-paid']
export const APP_STORE_DISCOVERY_MODES = ['mixed', 'apps', 'games'] as const
export type AppStoreDiscoveryMode = typeof APP_STORE_DISCOVERY_MODES[number]

export const APP_STORE_APP_DISCOVERY_TERMS = [
  '记账', '文档扫描', '文件管理', '照片编辑', '课程表', '词典翻译', '背单词', '笔记工具',
  '日历提醒', 'PDF阅读器', '运动计步', '睡眠记录', '旅行攻略', '地图导航', '食谱', '习惯打卡',
  '手账', '天气预报', '视频剪辑', '音频剪辑', '学习计划', '字体编辑', '相册整理', '番茄时钟',
]
export const APP_STORE_GAME_DISCOVERY_TERMS = [
  '模拟经营游戏', '塔防游戏', '卡牌游戏', '合成游戏', '解谜游戏', '角色扮演游戏', '动作游戏', '策略游戏',
  '生存游戏', '赛车游戏', '音乐游戏', '放置游戏', '跑酷游戏', '消除游戏', '农场游戏', '像素游戏',
  '独立游戏', '冒险游戏', '体育游戏', '射击游戏', '建造游戏', '文字游戏', '宠物养成游戏', '桌游游戏',
]

export const APP_STORE_DISCOVERY_TERMS = [
  ...APP_STORE_APP_DISCOVERY_TERMS,
  ...APP_STORE_GAME_DISCOVERY_TERMS,
]

function utcDayNumber(date: Date): number {
  return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 86_400_000)
}

function rotatingTerms(terms: string[], cycle: number, count: number) {
  const start = (cycle * count) % terms.length
  return Array.from({ length: count }, (_, offset) => terms[(start + offset) % terms.length])
}

export function appStoreDailyDiscoveryPlan(
  date = new Date(),
  queryCount = 12,
  mode: AppStoreDiscoveryMode = 'mixed',
) {
  const cycle = utcDayNumber(new Date(date.getTime() + 8 * 3600_000))
  const safeCount = Math.min(12, Math.max(1, Math.trunc(queryCount) || 12))
  let terms: string[]

  if (mode === 'games') {
    terms = rotatingTerms(APP_STORE_GAME_DISCOVERY_TERMS, cycle, safeCount)
  } else if (mode === 'apps') {
    terms = rotatingTerms(APP_STORE_APP_DISCOVERY_TERMS, cycle, safeCount)
  } else {
    const gameCount = Math.floor(safeCount / 2)
    const appCount = safeCount - gameCount
    const appTerms = rotatingTerms(APP_STORE_APP_DISCOVERY_TERMS, cycle, appCount)
    const gameTerms = rotatingTerms(APP_STORE_GAME_DISCOVERY_TERMS, cycle, gameCount)
    terms = Array.from({ length: safeCount }, (_, index) => (
      index % 2 === 0 ? appTerms.shift() : gameTerms.shift()
    )).filter((term): term is string => Boolean(term))
  }

  return { country: APP_STORE_DISCOVERY_COUNTRY, mode, terms, charts: APP_STORE_DISCOVERY_CHARTS }
}
