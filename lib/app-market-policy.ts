export const APP_STORE_DISCOVERY_COUNTRY = 'cn'
export const GOOGLE_PLAY_DISCOVERY_COUNTRY = 'my'
export const GOOGLE_PLAY_DISCOVERY_LANGUAGE = 'zh-CN'

// Filter before the daily limit so archived storefronts do not consume checks.
export const APP_MARKET_SOURCE_FILTER = [
  'source_type.not.in.(app_store,google_play)',
  'and(source_type.eq.app_store,source_url.ilike.https://apps.apple.com/cn/*)',
  'and(source_type.eq.google_play,source_url.ilike.https://play.google.com/store/apps/details?*gl=my*,source_url.ilike.*hl=zh-cn*)',
].join(',')

export function isTrackedMarketSource(type: string, value: string) {
  if (type !== 'app_store' && type !== 'google_play') return true
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:') return false
    if (type === 'app_store') return url.hostname === 'apps.apple.com' && /^\/cn\/app\//i.test(url.pathname)
    return url.hostname === 'play.google.com' && url.pathname === '/store/apps/details'
      && url.searchParams.get('gl')?.toLowerCase() === GOOGLE_PLAY_DISCOVERY_COUNTRY
      && url.searchParams.get('hl')?.toLowerCase() === GOOGLE_PLAY_DISCOVERY_LANGUAGE.toLowerCase()
  } catch { return false }
}
