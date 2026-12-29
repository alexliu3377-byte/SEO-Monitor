// 本地 PostgreSQL 兼容测试。开发机提供 @electric-sql/pglite，不连接线上项目。
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createReviewedWordsHandler, type ReviewedWordsService } from '../lib/word-review'
import { createRequire } from 'node:module'

test('真实 SQL + 取词路由：跨页、撤审、删除、重新通过和独立消费', async () => {
  const { PGlite } = createRequire(resolve('package.json'))('@electric-sql/pglite')
  const db = new PGlite()
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create table keyword_volume(keyword text primary key, content_category text, content_subcategory text, volume integer,
        package_name text, review_status text, review_at timestamptz);
      grant select on keyword_volume to service_role;
      insert into keyword_volume(keyword,content_category,review_status) values
        ('旧甲','游戏','ok'),('旧乙','游戏','ok'),('旧丙','游戏','ok'),('旧应用','应用','ok');`)
    const migration = readFileSync('supabase/migrations/20261228_agent_rotation.sql','utf8')
    await db.exec(migration)
    await db.exec(migration)
    await db.exec(`insert into keyword_volume(keyword,content_category,review_status,review_at) values
       ('新游戏甲','游戏','ok',now()),('新游戏乙','游戏','ok',now()),('新应用','应用','ok',now()),('不合格','游戏','issue',now());`)
    let limit = 2
    const service = {
      async rpc(name: string, args: Record<string,unknown>) {
        assert.equal(name,'agent_rotation_page')
        const { rows } = await db.query('select agent_rotation_page($1,$2,$3,$4,$5,$6,$7,$8) as page', Object.values(args))
        return {data: rows[0].page}
      },
      from(table: string) {
        const q = {
          select: () => q, eq: () => q,
          limit: () => ({data:[{value:{limit, words:'reviewed',articleLinks:false,blockedSites:['bad.test']}}]}),
          in: (_:string, words:string[]) => {
            assert.equal(table,'keyword_rank_pages')
            return { data:words.map(keyword=>({keyword,pages:[{url:keyword==='被过滤'?'https://bad.test/1':'https://example.test/page',title:'资料'}]})) }
          },
        }
        return q
      }
    } as unknown as ReviewedWordsService
    const key='f'.repeat(28)
    const route=createReviewedWordsHandler({getService:()=>service,getKeys:()=>[key]})
    const url='https://unit.invalid/api/agent/reviewed-words'
    const fetchFn=(u:string)=>route(new Request(u,{headers:{Authorization:'Bearer '+key}}))
    const get=async (lane:string, cursor='')=>(await fetchFn(url+'?rotation=2&kind=game&size=1&lane='+lane+'&cursor='+cursor)).json()
    await db.exec('set role service_role')
    const f=await get('fresh')
    assert.equal(f.more,true)
    const g=await get('fresh',f.cursor)
    assert.equal(g.more,false)
    assert.deepEqual(new Set([...f.words,...g.words].map(x=>x.word)),new Set(['新游戏甲','新游戏乙']))
    assert.equal((await get('fresh',g.cursor)).words.length,0)
    const old=await get('history')
    assert.equal(old.more,true)
    assert.ok(old.cursor)
    assert.notEqual((await get('history',old.cursor)).words[0].word,old.words[0].word)
    await db.exec('reset role')
    const dir=process.env.QIXIN_DESKTOP
    if (dir) {
      const load=(file:string)=>import(pathToFileURL(resolve(dir,'lib',file+'.mjs')).href)
      const {poolApi}=await load('word-pool')
      const {createWordFeedScheduler}=await load('word-feed')
      function server() {
        let id=0
        const data={pool:[] as {word:string;status:string;kind:string;backendTickets?:unknown}[],machines:[],claims:[],publications:[]}
        const pool=poolApi({load:async()=>data,save:async()=>{},randomId:()=>String(++id),now:Date.now,partitionedPool:true})
        const hub={feedCursor:pool.feedCursor,setFeedCursor:pool.setFeedCursor,poolAdd:pool.add,poolRevoke:pool.revokeWords}
        const run=async()=> {
          const state=await createWordFeedScheduler({getConfig:()=>({apis:[{id:'api-r',url,key,rotation:true}]}),hub,fetchFn}).runOnce()
          const r=state.apiResults['api-r']
          assert.equal(r.error,undefined,JSON.stringify(r))
          assert.equal(r.raw,r.added+r.duplicates+r.restored+r.businessFiltered+r.capacityDeferred)
          assert.ok(r.game.raw<=limit&&r.app.raw<=limit)
          return r
        }
        return {data,run}
      }
      const a=server(),b=server()
      const first=await a.run()
      assert.equal(first.added,4)
      assert.equal((await b.run()).added,4)
      assert.deepEqual(a.data.pool.map(x=>x.word),b.data.pool.map(x=>x.word))
      limit=1
      for(let i=0;i<12;i++)await a.run()
      assert.equal(a.data.pool.length,7)
      assert.equal(b.data.pool.length,4)
      await db.exec(`update keyword_volume set review_status='issue' where keyword='新游戏甲';
        delete from keyword_volume where keyword='新游戏乙';
        update keyword_volume set content_category='游戏' where keyword='旧应用';`)
      limit=5
      const r=await a.run()
      assert.equal(r.revoked,2)
      assert.equal(a.data.pool.find(x=>x.word==='旧应用')?.kind,'game')
      await db.exec(`update keyword_volume set review_status='ok' where keyword='新游戏甲';
        insert into keyword_volume(keyword,content_category,review_status) values('被过滤','游戏','ok');`)
      const back=await a.run()
      assert.equal(back.restored,1)
      assert.ok(back.upstreamFiltered>0)
      assert.equal(a.data.pool.filter(x=>x.word==='新游戏甲'&&x.status==='open').length,1)
      assert.equal(a.data.pool.length,7)
    }
    // 多个词同一事务审核。翻页期间在已读键之前插入新词，并撤下一条尚未处理的记录。
    await db.exec("insert into keyword_volume(keyword,content_category,review_status) select '批次'||n,'游戏','ok' from generate_series(1,503) n")
    const bulk=async (cursor='')=>(await fetchFn(url+'?rotation=2&kind=game&size=500&lane=fresh&cursor='+cursor)).json()
    limit=1000
    const firstPage=await bulk()
    assert.equal(firstPage.scanned,500)
    assert.equal(firstPage.more,true)
    const original=Array.from({length:503},(_,i)=>'批次'+(i+1))
    const seen=new Set<string>(firstPage.words.map((x:{word:string})=>x.word))
    const removed=original.find(x=>!seen.has(x))!
    await db.query("update keyword_volume set review_status='issue' where keyword=$1",[removed])
    await db.exec("insert into keyword_volume(keyword,content_category,review_status) values('A前插','游戏','ok')")
    const secondPage=await bulk(firstPage.cursor)
    assert.equal(secondPage.more,false)
    for(const x of secondPage.words)seen.add(x.word)
    assert.ok(!seen.has('A前插')&&!seen.has(removed))
    assert.equal(original.filter(x=>!seen.has(x)).length,1)
    const followUp=await bulk(secondPage.cursor)
    assert.deepEqual(followUp.words.map((x:{word:string})=>x.word),['A前插'])
    const revoked=await (await fetchFn(url+'?rotation=2&kind=game&size=500&lane=withdraw')).json()
    assert.ok(revoked.revoked.includes(removed))
    // 整批更新搜索量不产生变更，改大类仍然产生。
    const changes=async ()=>(await db.query<{c:number}>('select count(*)::int c from agent_review_changes where stamp>=$1::xid8',[mark])).rows[0].c
    const mark=(await db.query<{x:string}>('select pg_current_xact_id()::text x')).rows[0].x
    await db.exec('update keyword_volume set volume=coalesce(volume,0)+1')
    assert.equal(await changes(),0)
    await db.exec("update keyword_volume set content_subcategory='动作' where keyword='A前插'")
    assert.equal(await changes(),1)
    await db.exec('set role anon')
    await assert.rejects(db.query("select * from agent_review_changes"), /permission denied/)
    await db.exec('reset role')
  } finally { await db.close() }
})