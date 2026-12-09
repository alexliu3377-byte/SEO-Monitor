import { createReviewedWordsHandler, type ReviewedWordsService } from '@/lib/word-review'
import { createServiceClient } from '@/lib/supabase-server'

import { FEED_SOURCE_COLUMNS, readExternalAgentFeed, type AgentFeedSourceRow } from '@/lib/agent-feed-sources'

export const maxDuration = 30
export const dynamic = 'force-dynamic'

// 奇心 Agent 取「词库审核」里能做的词（带排名页和竞品日收的链接）：只读、专用密钥（和排名词同一套）。
export const GET = createReviewedWordsHandler({
  getService: () => createServiceClient() as unknown as ReviewedWordsService,
  loadSources: async service => {
    const { data, error } = await service.from('agent_word_sources').select(FEED_SOURCE_COLUMNS)
      .order('priority', { ascending: true }).order('id', { ascending: true })
    if (error) throw error
    return (data ?? []) as AgentFeedSourceRow[]
  },
  readSource: readExternalAgentFeed,
  getKeys: () => [process.env.KEYWORD_LIBRARY_FEED_KEY, process.env.AGENT_WORD_FEED_SECRET],
})
