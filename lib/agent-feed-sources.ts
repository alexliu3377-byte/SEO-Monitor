import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { AgentFeedSource } from './agent-feed-settings'

export type AgentFeedSourceRow = AgentFeedSource & { endpoint: string | null; bearer_env: string | null }
export const FEED_SOURCE_COLUMNS = 'id,name,kind,enabled,endpoint,bearer_env'
export const publicFeedSource = ({ id, name, kind, enabled }: AgentFeedSourceRow): AgentFeedSource => ({ id, name, kind, enabled })

const blocked = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(address, prefix)

export function externalFeedUrl(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.hash ||
      isIP(url.hostname) || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(url.hostname)) {
    throw new Error('Invalid feed endpoint')
  }
  return url
}

const MAX_BYTES = 4 * 1024 * 1024

export async function readExternalAgentFeed(source: AgentFeedSourceRow): Promise<unknown> {
  const url = externalFeedUrl(source.endpoint ?? '')
  const signal = AbortSignal.timeout(6000)
  const addresses = await lookup(url.hostname, { family: 4, all: true })
  signal.throwIfAborted()
  if (!addresses.length || addresses.some(({ address }) => blocked.check(address))) throw new Error('Invalid feed host')
  let key: string | undefined
  if (source.bearer_env) {
    if (!/^AGENT_SOURCE_[A-Z0-9_]+$/.test(source.bearer_env)) throw new Error('Invalid feed credential reference')
    key = process.env[source.bearer_env]?.trim()
    if (!key) throw new Error('Feed credential missing')
  }
  return new Promise((resolve, reject) => {
    // Connect to a validated address. The URL hostname still controls TLS and Host.
    const req = request(url, {
      family: 4, signal, agent: false,
      lookup: (_hostname, _options, cb) => cb(null, addresses[0].address, 4),
      headers: { Accept: 'application/json', ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    }, res => {
      if (res.statusCode !== 200) {
        res.destroy()
        reject(new Error('Feed returned a non-success response'))
        return
      }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_BYTES) {
          res.destroy(new Error('Feed response too large'))
          return
        }
        chunks.push(chunk)
      })
      res.on('error', reject)
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))) } catch (error) { reject(error) }
      })
    })
    req.on('error', reject)
    req.end()
  })
}
