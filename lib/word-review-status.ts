// 词库审核状态（负责人 2026-12-03）：pending 待审核 / ok 能做 / issue 有问题。页面和接口都用，不能引用服务端模块。
export const REVIEW_STATUSES = ['pending', 'ok', 'issue'] as const
export type ReviewStatus = typeof REVIEW_STATUSES[number]
export const REVIEW_LABELS: Record<ReviewStatus, string> = { pending: '待审核', ok: '能做', issue: '有问题' }
