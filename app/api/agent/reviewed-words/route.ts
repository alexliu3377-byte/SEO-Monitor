import { createReviewedWordsHandler, type ReviewedWordsService } from '@/lib/word-review'
import { createServiceClient } from '@/lib/supabase-server'

export const maxDuration = 30
export const dynamic = 'force-dynamic'

// 奇心 Agent 取「词库审核」里能做的词（带排名页和竞品日收的链接）：只读、专用密钥（和排名词同一套）。
export const GET = createReviewedWordsHandler({
  getService: () => createServiceClient() as unknown as ReviewedWordsService,
  getKeys: () => [process.env.KEYWORD_LIBRARY_FEED_KEY, process.env.AGENT_WORD_FEED_SECRET],
})
