export const BAMEN_LIST_URL = 'https://www.bamenshenqi.com/game/0-new'

export function parseBamenGameUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048) return null
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || !['www.bamenshenqi.com', 'm.bamenshenqi.com', 'bamenshenqi.com'].includes(url.hostname)
      || url.username || url.password || url.port) return null
    const id = /^\/game\/(\d{1,15})\.html$/.exec(url.pathname)?.[1]
    return id ? { id, url: `https://www.bamenshenqi.com/game/${id}.html` } : null
  } catch {
    return null
  }
}
