# 审核词增量接口候选 0.8.42

独立于生产。当前只启用 reviewed 的配置支持新读取模式。已混合启用排名词或外部 API 时保留原优先级和原整批格式。未提供 rotation=2 的请求，包括 ?words= 补链，沿用原路径。现有管理员每类上限、来源、分类、搜索量及链接过滤不变。

## 上线顺序（待批准，未执行）

1. 检查数据库 PostgreSQL 支持 xid8、pg_current_xact_id、pg_current_snapshot 及 pg_snapshot_xmin。评估 keyword_volume 建索引和创建触发器的写锁窗口，生产大表可提前在事务外并发预建同名索引。先执行 supabase/migrations/20261228_agent_rotation.sql。变更表每个发生过审核变动的关键词只存最后一次事务位置，不存消费进度。旧合格词由历史通道轮转，不批量回填。匿名及普通账号不能访问。
2. 发布读取端后再启用新 Agent。旧请求不使用 RPC。新请求 lane=fresh/history，kind=game/app。历史按关键词唯一顺序读取，固定本轮上界。增量按事务号和关键词联合定位，用最早在途事务作安全上界，长事务可能延迟可见性。游标不使用毫秒时间、页码或 offset。另有 lane=withdraw 控制消息，专门让撤下不受接收容量阻塞。新审核通过、撤销、改类、删除按最新状态同步。重新激活前已删除且无变更记录的旧词不追溯。链接独立变化由历史轮转及既有补链路径负责。
3. 回退先还原取词方或关闭轮转，再回退 HTTP 路由。保留数据库变更索引及触发器以便无损接续。任何生产操作须另行批准。

## 本地复核

开发环境需 tsx 和 @electric-sql/pglite（仅测试使用，可通过 NODE_PATH 指向开发机已有依赖）。将 QIXIN_DESKTOP 设为 0.8.42 的 desktop 绝对路径，运行 tsx --test scripts/check-agent-rotation.ts tests/word-review.test.ts。实际迁移 SQL 在内存 PostgreSQL 引擎执行两次，测试审核词 RPC、服务角色和匿名拒绝、同事务 503 条跨页、前插及撤审、删除与重新审核。实际 HTTP 路由处理函数对接两套独立 Agent 调度器及词池，模拟参考链接、授权和配置，不读取线上词库。未设置 QIXIN_DESKTOP 时只验证上游路径。