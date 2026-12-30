import { createSourceRulesHandler } from '@/lib/agent-source-rules-api'
import type { ReviewedWordsService } from '@/lib/word-review'
import { createServiceClient } from '@/lib/supabase-server'

export const dynamic = 'force-dynamic'

export const GET = createSourceRulesHandler({
  getService: () => createServiceClient() as unknown as ReviewedWordsService,
  getKeys: () => [process.env.KEYWORD_LIBRARY_FEED_KEY, process.env.AGENT_WORD_FEED_SECRET],
})
