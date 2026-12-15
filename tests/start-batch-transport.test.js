import assert from 'node:assert/strict'
import { test } from 'vitest'
import { batchStartsEnabled, flushRankingEvents, queueRankingEvent } from '../worker/ranking.js'
import { MatchRoom } from "../worker/index.js"

const env = {
  RANKINGS_PUBLIC: 'true',
  RANKING_SUPABASE_URL: 'https://db.invalid',
  RANKING_PUBLISHABLE_KEY: 'sb_publishable_fixture',
  RANKING_INGEST_KEY: 'd'.repeat(64),
}
const batch = { ...env, RANKING_START_BATCH: 'true' }
const matchId = '00000000-0000-4000-8000-000000000011'
const start = { matchId, seat: 0, kind: 'start', playerId: '1'.repeat(64), displayName: 'Fixture', startedAt: 1796655599000, outcome: null, finishReason: null, score: null }
const other = { ...start, seat: 1, playerId: null, displayName: null }
const named = { ...start, kind: 'result', outcome: 'win', score: 444, finishReason: 'heart' }
const key = x => queueRankingEvent(x)[0]
const memory = (...events) => {
  const rows = new Map(events.map(queueRankingEvent))
  return {
    rows,
    list: async ({ prefix, limit, startAfter }) => new Map([...rows].sort().filter(([k]) => k.startsWith(prefix) && (!startAfter || k > startAfter)).slice(0, limit)),
    get: async k => rows.get(k),
    put: async (k, v) => rows.set(k, v),
    delete: async k => rows.delete(k),
  }
}
test('default OFF, exactly one transport, two seats and persisted canonical ranking record', async () => {
  const rows = new Map(), calls = []
  const accept = e => {
    const old = rows.get(key(e))
    if (old) assert.deepEqual(old, e)
    rows.set(key(e), e)
  }
  const sender = async (url, req) => {
    assert.equal(url.hostname, 'db.invalid')
    assert.equal(req.headers['X-Songen3-Ranking-Key'], env.RANKING_INGEST_KEY)
    const body = JSON.parse(req.body)
    calls.push([url.pathname.split('/').pop(), body])
    if (body.p_events) {
      for (const event of body.p_events) accept(event)
      return Response.json({ items: { 1:'accepted', 2:'accepted' } })
    }
    if (body.p_event.kind === 'result') assert.ok(rows.has(key(start)))
    accept(body.p_event)
    return Response.json(true)
  }
  assert.equal(batchStartsEnabled(env), false)
  await flushRankingEvents(memory(start, other), env, sender, 0)
  assert.equal(calls.length, 2)
  const retryOldAndNew = memory(start, other, named)
  await flushRankingEvents(retryOldAndNew, batch, sender, 60000)
  assert.deepEqual(calls.slice(2), [
    ['submit_songen3_online_starts_batch_v1', { p_events: [start, other] }],
    ['submit_songen3_online_event', { p_event: named }],
  ])
  assert.equal(retryOldAndNew.rows.size, 0)
  assert.equal([...rows.values()].filter(e => e.kind === 'start').length, 2)
  assert.equal([...rows.values()].find(e => e.kind === 'result').score, 444)
})
test('lost response and invalid ack leave persistent outbox; backoff gates resends', async () => {
  const qs = memory(start, other, named)
  const calls = []
  const sender = async (_url, req) => {
    const body = JSON.parse(req.body)
    calls.push(body)
    if (calls.length === 1) throw Error('local mock response loss')
    if (calls.length === 2) return Response.json({ items: { 1:'accepted' } })
    if (body.p_events) return Response.json({ items: { 1:'accepted', 2:'accepted' } })
    return Response.json(true)
  }
  await flushRankingEvents(qs, batch, sender, 0)
  await flushRankingEvents(qs, batch, sender, 50000)
  assert.equal(calls.length, 1)
  assert.equal(qs.rows.get(key(named)), named)
  await flushRankingEvents(qs, batch, sender, 76000)
  assert.equal(qs.rows.get(key(start)), start)
  await flushRankingEvents(qs, batch, sender, 230000)
  assert.deepEqual(calls.slice(0, 3), Array(3).fill({ p_events: [start, other] }))
  assert.deepEqual(calls[3], { p_event: named })
  assert.equal(qs.rows.size, 0)
})
test('confirmed invalid start is retained and blocks only its score across rollback', async () => {
  const qs = memory(start, other, named)
  const calls = []
  const sender = async (_url, req) => {
    calls.push(JSON.parse(req.body))
    return Response.json({ items: { 1:'rejected', 2:'accepted' } })
  }
  await flushRankingEvents(qs, batch, sender, 0)
  await flushRankingEvents(qs, env, sender, 60000)
  assert.equal(calls.length, 1)
  assert.equal(qs.rows.get(key(start).replace('ranking:', 'ranking-held:')), start)
  assert.equal(qs.rows.get(key(named).replace('ranking:', 'ranking-held:')), named)
  assert.equal(qs.rows.size, 2)
})

test('batch off when absent or explicitly false; explicit true cannot batch with legacy server credentials', async () => {
  const oldEnv = { ...env, RANKING_PUBLISHABLE_KEY: undefined, RANKING_INGEST_KEY: undefined, RANKING_API_KEY: 'sb_secret_fixture' }
  for (const disabled of [env, { ...env, RANKING_START_BATCH: 'false' }, { ...oldEnv, RANKING_START_BATCH: 'true' }]) {
    const qs = memory(start, other, named)
    const requests = []
    assert.equal(batchStartsEnabled(disabled), false)
    const sender = async (url, req) => {
      assert.equal(url.hostname, 'db.invalid')
      requests.push({ endpoint: url.pathname.split('/').pop(), body: JSON.parse(req.body) })
      return Response.json(true)
    }
    await flushRankingEvents(qs, disabled, sender, 1)
    await flushRankingEvents(qs, disabled, sender, 2)
    const endpoint = disabled.RANKING_API_KEY ? 'record_songen3_online_event' : 'submit_songen3_online_event'
    assert.equal(qs.rows.size, 0)
    assert.deepEqual(requests.map(r => r.endpoint), [endpoint, endpoint, endpoint])
    assert.deepEqual(requests.map(r => r.body), [start, other, named].map(p_event => ({ p_event })))
  }
})

test('actual MatchRoom does not mark a held result sent when its start and finish were queued together', async () => {
  const result = { matchId, rankingStatus: 'pending' }
  const db = memory()
  const writes = []
  const set = db.put
  db.put = async (key, value) => {
    if (typeof key === 'object') {
      writes.push(Object.keys(key))
      for (const [record, event] of Object.entries(key)) await set(record, event)
      return
    }
    await set(key, value)
  }
  const fake = {
    ctx: { storage: db, abort: assert.fail, getWebSockets: () => [] },
    session: {
      data: { history: { [matchId]: { result, memberHashes: [] } }, members: [], phase: 'finished' },
      events: [start, other, named],
      matchId,
      result: () => result,
      drainEvents() { this.events.splice(0) },
    },
    env: batch, retryAt: null,
    async schedule() {},
    async commit() { return MatchRoom.prototype.commit.call(this) },
    async refreshRanking() { return MatchRoom.prototype.refreshRanking.call(this) },
  }

  await fake.commit()
  assert.equal(result.rankingStatus, 'pending')
  assert.deepEqual(writes[0], ['room', key(start), key(other), key(named), 'room-ranking-retry-at:v1'])
  await flushRankingEvents(db, batch, async (url, req) => {
    assert.equal(url.pathname.split('/').pop(), 'submit_songen3_online_starts_batch_v1')
    assert.deepEqual(JSON.parse(req.body), { p_events: [start, other] })
    return Response.json({ items: { 1:'rejected', 2:'accepted' } })
  }, 60000)
  assert.equal((await db.list({ prefix: 'ranking:' })).size, 0)
  assert.equal(db.rows.get(key(named).replace('ranking:', 'ranking-held:')), named)
  await fake.refreshRanking()
  assert.equal(result.rankingStatus, 'pending')
  await fake.commit()
  assert.equal(result.rankingStatus, 'pending')
  assert.equal(db.rows.get('room').history[matchId].result.rankingStatus, 'pending')
})

test('partial start receipts reset cumulative failures without losing the unaccepted seat', async () => {
  const qs=memory(start,other);
  const calls=[];
  const sender=async (_url,req)=>{
    const body=JSON.parse(req.body);calls.push(body);
    if(calls.length<=2) return new Response(null,{status:503});
    if(calls.length===3) return Response.json({items:{1:'accepted',2:'retry'}});
    return Response.json({items:{1:'accepted'}});
  };
  await flushRankingEvents(qs,batch,sender,0);
  await flushRankingEvents(qs,batch,sender,76000);
  await flushRankingEvents(qs,batch,sender,230000);
  assert.equal(qs.rows.has(key(start)),false);
  assert.equal(qs.rows.get(key(other)),other);
  await flushRankingEvents(qs,batch,sender,289999);
  assert.equal(calls.length,3);
  await flushRankingEvents(qs,batch,sender,306000);
  assert.deepEqual(calls[3],{p_events:[other]});
  assert.equal(qs.rows.has(key(other)),false);
});
test('429 honors numeric Retry-After without writing or discarding an unaccepted start', async () => {
  const qs=memory(start);
  const calls=[];
  const sender=async (_url,req)=>{
    calls.push(JSON.parse(req.body));
    if(calls.length===1) return new Response(null,{status:429,headers:{'retry-after':'120'}});
    return Response.json({items:{1:'accepted'}});
  };
  await flushRankingEvents(qs,batch,sender,0);
  const due=qs.rows.get('ranking-batch-retry').at;
  assert.ok(due>=120000&&due<125000);
  await flushRankingEvents(qs,batch,sender,due-1);
  assert.equal(calls.length,1);
  assert.equal(qs.rows.get(key(start)),start);
  await flushRankingEvents(qs,batch,sender,due);
  assert.deepEqual(calls,[{p_events:[start]},{p_events:[start]}]);
  assert.equal(qs.rows.has(key(start)),false);
});

test('accepted seat can register its result while the other start awaits its HTTP date', async () => {
  const qs=memory(start,other,named), calls=[];
  const now=Date.UTC(2026,11,9,7,50);
  let n=0;
  const sender=async (_url,req)=>{
    const body=JSON.parse(req.body);calls.push(body);
    if(!body.p_events) return Response.json(true);
    if(++n===1) return Response.json({items:{1:'accepted',2:'retry'}});
    if(n===2) return new Response(null,{status:503,headers:{'retry-after':new Date(now+200000).toUTCString()}});
    return Response.json({items:{1:'accepted'}});
  };
  await flushRankingEvents(qs,batch,sender,now);
  assert.deepEqual(calls,[{p_events:[start,other]},{p_event:named}]);
  assert.equal(qs.rows.get(key(other)),other);
  await flushRankingEvents(qs,batch,sender,now+76000);
  const due=qs.rows.get('ranking-batch-retry').at;
  assert.ok(due>=now+200000&&due<now+205000);
  await flushRankingEvents(qs,batch,sender,due-1);
  assert.equal(calls.length,3);
  await flushRankingEvents(qs,batch,sender,due);
  assert.deepEqual(calls[3],{p_events:[other]});
  assert.equal(qs.rows.size,0);
});

test('unconfirmed result retries do not starve a later start in the sorted durable queue', async () => {
  const oldResults=Array.from({length:12},(_,i)=>({...named,
    matchId:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')}));
  const newStart={...start,matchId:'10000000-0000-4000-8000-000000000011'};
  const db=memory(...oldResults,newStart), requests=[];
  const sender=async (_url,req)=>{
    const payload=JSON.parse(req.body);
    if(!payload.p_events)return Response.json(false);
    requests.push(payload.p_events);
    return Response.json({items:{1:'accepted'}});
  };
  await flushRankingEvents(db,batch,sender,0);
  await flushRankingEvents(db,batch,sender,60000);
  assert.deepEqual(requests,[[newStart]]);
  assert.equal(db.rows.has(key(newStart)),false);
  assert.ok(oldResults.every(e=>db.rows.has(key(e))));
  await flushRankingEvents(db,batch,sender,120000);
  assert.deepEqual(requests,[[newStart]]);
});

test('a result on the following page waits for its own start receipt', async () => {
  const old=Array.from({length:11},(_,i)=>({...named,
    matchId:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')}));
  const freshStart={...start,matchId:'10000000-0000-4000-8000-000000000012'};
  const freshResult={...named,matchId:freshStart.matchId};
  const db=memory(...old,freshStart,freshResult);
  let requests=0, scored=0;
  const sender=async (_url,req)=>{
    const p=JSON.parse(req.body);
    if(p.p_events) return Response.json({items:{1:++requests===1?'retry':'accepted'}});
    if(p.p_event.matchId===freshStart.matchId){scored++;return Response.json(true);}
    return Response.json(false);
  };
  await flushRankingEvents(db,batch,sender,0);
  await flushRankingEvents(db,batch,sender,60000);
  assert.equal(scored,0);
  assert.equal(db.rows.get(key(freshResult)),freshResult);
  await flushRankingEvents(db,batch,sender,120000);
  assert.equal(requests,2);
  await flushRankingEvents(db,batch,sender,180000);
  assert.equal(scored,1);
});

test('room alarms preserve the same seat event and spread retries after the server floor',async()=>{
  const realNow=Date.now,realRandom=Math.random,realFetch=globalThis.fetch;
  try {
    for(const [serverFloor,expected] of [[120,[120000,122500,124999]],[3600,[3600000,3600000,3600000]]]){
      const sentAt=[];
      for(const sample of [0,0.5,0.9999]){
        let now=0, alarm=null; const requests=[];
        Date.now=()=>now; Math.random=()=>sample;
        const event={kind:'start',matchId:'00000000-0000-4000-8000-000000000042',seat:0,startedAt:42};
        const record=queueRankingEvent(event); const rows=new Map([record]);
        const storage={
         get:async k=>rows.get(k),put:async(k,v)=>rows.set(k,v),delete:async k=>rows.delete(k),
         list:async({prefix,limit,startAfter})=>new Map([...rows].sort().filter(([k])=>k.startsWith(prefix)&&(!startAfter||k>startAfter)).slice(0,limit)),
         getAlarm:async()=>alarm,setAlarm:async value=>{alarm=value;},deleteAlarm:async()=>{alarm=null;},
        };
        const room={ctx:{storage,getWebSockets:()=>[]},listingRetryAt:null,retryAt:0,
          env:{RANKINGS_PUBLIC:'true',RANKING_START_BATCH:'true',RANKING_SUPABASE_URL:'https://fixture.invalid',
            RANKING_PUBLISHABLE_KEY:'sb_publishable_fixture',RANKING_INGEST_KEY:'d'.repeat(64)},
          session:{phase:'finished',data:{members:[],history:{}},nextLobbyPresenceCheck:()=>Infinity,prune(){}},
          run:async fn=>fn(),schedule:MatchRoom.prototype.schedule,refreshRanking:MatchRoom.prototype.refreshRanking};
        globalThis.fetch=async (url,init)=>{
         assert.equal(url.hostname,'fixture.invalid');
         requests.push([now,JSON.parse(init.body)]);
         return requests.length===1
          ? new Response(null,{status:429,headers:{'retry-after':String(serverFloor)}})
          : Response.json({items:{1:'accepted'}});
        };
        await MatchRoom.prototype.alarm.call(room);
        for(let i=0;alarm!==null&&i<70;i++){now=alarm;await MatchRoom.prototype.alarm.call(room);}
        assert.deepEqual(requests.map(([,body])=>body),[{p_events:[event]},{p_events:[event]}]);
        assert.equal(alarm,null,'no idle retry after acknowledgement');
        assert.equal(rows.has(record[0]),false);
        sentAt.push(requests[1][0]);
      }
      assert.deepEqual(sentAt,expected);
    }
  } finally {Date.now=realNow;Math.random=realRandom;globalThis.fetch=realFetch;}
});


for (const status of [429, 503]) {
  test(`legacy start persists HTTP ${status} wait without holding confirmed ranking results`, async () => {
    const now = Date.parse('2026-12-07T14:59:59Z')
    const qs = memory(start)
    const calls = []
    const prior = { ...named, matchId: '00000000-0000-4000-8000-000000000022' }
    const sender = async (_url, req) => {
      const e = JSON.parse(req.body).p_event
      calls.push(e)
      if (calls.length === 1) return new Response(null, {
        status, headers: { 'Retry-After': status === 429 ? '600' : new Date(now + 600_000).toUTCString() },
      })
      return Response.json(true)
    }
    assert.equal((await flushRankingEvents(qs, env, sender, now)).startRetryAt, now + 600_000)
    const [priorKey, event] = queueRankingEvent(prior)
    await qs.put(priorKey, event)
    await qs.put(key(named), named)
    await flushRankingEvents(qs, env, sender, now + 60_000)
    assert.deepEqual(calls, [start, prior], 'independent score can advance, but the held start and its own score cannot')
    assert.ok(qs.rows.has(key(start)))
    await flushRankingEvents(qs, env, sender, now + 600_001)
    assert.deepEqual(calls, [start, prior, start, named])
    assert.equal(qs.rows.size, 0)
  })
}

for (const [label, config] of [['legacy', env], ['batch', batch]]) {
  for (const format of ['seconds', 'date']) {
    test(`${label}: delayed overload response honors Retry-After ${format}`, async () => {
      const requestAt = start.startedAt;
      const delay = 3_250;
      const retryAt = requestAt + (format === 'seconds' ? delay + 120_000 : 123_000);
      const storage = memory(start);
      let clock = requestAt;
      let requests = 0;
      const before = Date.now;
      const random = Math.random;
      Date.now = () => clock;
      Math.random = () => 0;
      try {
        const recorded = [];
        const send = async (url, init) => {
          assert.equal(url.hostname, 'db.invalid');
          const envelope = JSON.parse(init.body);
          recorded.push(label === 'batch' ? envelope.p_events : [envelope.p_event]);
          requests++;
          if (requests > 1) {
            return Response.json(label === 'batch' ? { items: { '1': 'accepted' } } : true);
          }
          clock += delay;
          const value = format === 'seconds' ? '120' : new Date(retryAt).toUTCString();
          return new Response('', { status: 503, headers: { 'Retry-After': value } });
        };
        assert.equal((await flushRankingEvents(storage, config, send)).startRetryAt, retryAt);
        clock = retryAt - 1;
        assert.equal((await flushRankingEvents(storage, config, send)).startRetryAt, retryAt);
        assert.equal(requests, 1, 'no request before the server floor');
        assert.equal(storage.rows.get(key(start)), start);
        clock = retryAt;
        await flushRankingEvents(storage, config, send);
        assert.equal(requests, 2);
        assert.deepEqual(recorded, [[start], [start]], 'retry preserves the original match, seat and timestamp');
        assert.equal(storage.rows.has(key(start)), false);
        clock += 120_000;
        await flushRankingEvents(storage, config, send);
        assert.equal(requests, 2, 'accepted start does not reappear on a later alarm');
      } finally {
        Date.now = before;
        Math.random = random;
      }
    });
  }
}

test('legacy rolling pages deliver a later start without dropping twelve unconfirmed results', async () => {
  const old=Array.from({length:12},(_,i)=>({...named,
    matchId:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')}));
  const target={...start,matchId:'10000000-0000-4000-8000-000000000011'};
  const storage=memory(...old,target), starts=[];
  const writer=async (url,req)=>{
    assert.equal(url.hostname,'db.invalid');
    const e=JSON.parse(req.body).p_event;
    if(e.kind==='result')return Response.json(false);
    starts.push(e);
    return Response.json(true);
  };
  for (const now of [0,60000,120000,180000]) await flushRankingEvents(storage,env,writer,now);
  assert.deepEqual(starts,[target]);
  assert.equal(storage.rows.has(key(target)),false);
  assert.ok(old.every(e=>storage.rows.has(key(e))));
});

test('legacy result across the page boundary waits through its own start Retry-After', async () => {
  const old=Array.from({length:11},(_,i)=>({...named,
    matchId:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')}));
  const target={...start,matchId:'10000000-0000-4000-8000-000000000011'};
  const result={...named,matchId:target.matchId};
  const storage=memory(...old,target,result), attempts=[];
  const writer=async (url,req)=>{
    assert.equal(url.hostname,'db.invalid');
    const e=JSON.parse(req.body).p_event;
    if(e.matchId!==target.matchId)return Response.json(false);
    attempts.push(e);
    if(attempts.length===1)return new Response('',{status:503,headers:{'Retry-After':'120'}});
    return Response.json(true);
  };
  await flushRankingEvents(storage,env,writer,0);
  await flushRankingEvents(storage,env,writer,60000);
  assert.deepEqual(attempts,[target]);
  assert.ok(storage.rows.has(key(target))&&storage.rows.has(key(result)));
  await flushRankingEvents(storage,env,writer,120000);
  await flushRankingEvents(storage,env,writer,180000);
  assert.deepEqual(attempts,[target,target,result]);
  assert.equal(storage.rows.has(key(target)),false);
  assert.equal(storage.rows.has(key(result)),false);
});

test('a failing older result on the same legacy page does not block a fresh start', async () => {
  const old=Array.from({length:11},(_,i)=>({...named,
    matchId:'00000000-0000-4000-8000-'+String(i+1).padStart(12,'0')}));
  const target={...start,matchId:'10000000-0000-4000-8000-000000000011'};
  const storage=memory(...old,target), starts=[];
  const writer=async (url,req)=>{
    assert.equal(url.hostname,'db.invalid');
    const e=JSON.parse(req.body).p_event;
    if(e.kind==='result')return new Response('',{status:503});
    starts.push(e);
    return Response.json(true);
  };
  for (const now of [0,60000,120000]) await flushRankingEvents(storage,env,writer,now);
  assert.deepEqual(starts,[target]);
  assert.equal(storage.rows.has(key(target)),false);
  assert.ok(old.every(e=>storage.rows.has(key(e))));
});

for(const serverWait of [false,true])test('recreating a room keeps the batch deadline through unrelated alarms (Retry-After: '+serverWait+')',async()=>{
 const realNow=Date.now, realFetch=globalThis.fetch, realRandom=Math.random;
 let now=0, alarm=null, pendingInit, writes=[];
 const db=memory(), put=db.put;
 db.put=async (key,value)=>{
   if(typeof key==='string')return put(key,value);
   writes.push(Object.keys(key));
   for(const [name,entry] of Object.entries(key))await put(name,structuredClone(entry));
 };
 db.getAlarm=async()=>alarm;
 db.setAlarm=async value=>{alarm=value;};
 db.deleteAlarm=async()=>{alarm=null;};
 const ctx={storage:db,getWebSockets:()=>[],abort:assert.fail,
   blockConcurrencyWhile(task){pendingInit=task();}};
 const reopened=async()=>{
   const room=new MatchRoom(ctx,batch);
   await pendingInit;
   return room;
 };
 const rows=[{...start,startedAt:0},{...other,startedAt:0}];
 const seen=[];
 try{
   Date.now=()=>now;
   Math.random=()=>0;
   globalThis.fetch=async(url,init)=>{
     assert.equal(url.hostname,'db.invalid');
     assert.match(url.pathname,/submit_songen3_online_starts_batch_v1$/);
     seen.push([now,JSON.parse(init.body)]);
     if(serverWait && seen.length===1)return new Response(null,{status:429,headers:{'Retry-After':'120'}});
     return Response.json({items:{1:'accepted',2:'accepted'}});
   };
   let room=await reopened();
   room.session.events.push(...rows);
   await room.commit();
   assert.equal(alarm,60000);
   now=10000;
   room=await reopened();
   // A separate room deadline can call alarm before the ranking deadline.
   await room.alarm();
   assert.deepEqual(seen,[]);
   assert.equal(alarm,60000);
   now=59999;
   room=await reopened();
   await room.alarm();
   assert.deepEqual(seen,[]);
   assert.equal(alarm,60000);
   now=60000;
   await room.alarm();
   assert.deepEqual(seen,[[60000,{p_events:rows}]]);
   if(serverWait){
     assert.equal((await db.list({prefix:'ranking:'})).size,2);
     for(const instant of [70000,120000,179999,180000]){
       now=instant;
       room=await reopened();
       await room.alarm();
     }
     assert.deepEqual(seen,[[60000,{p_events:rows}],[180000,{p_events:rows}]]);
   }
   assert.equal((await db.list({prefix:'ranking:'})).size,0);
   assert.equal(db.rows.has('room-ranking-retry-at:v1'),false);
   assert.equal(alarm,null);
   assert.ok(writes[0].includes('room-ranking-retry-at:v1'),'store initial deadline in the same durable write');
 }finally{
   Date.now=realNow;
   Math.random=realRandom;
   globalThis.fetch=realFetch;
 }
});

for (const [label, from, to] of [['rollback', batch, env], ['enable', env, batch]]) {
  test(label + ': restored room keeps the start deadline across transports without blocking other scores', async () => {
    const original = { now: Date.now, random: Math.random, fetch: globalThis.fetch }
    const t = start.startedAt, due = t + 600_000
    const prior = { ...named, matchId: '00000000-0000-4000-8000-000000000022' }
    const parked = key(other).replace('ranking:', 'ranking-held:')
    const db = memory(start, named)
    await db.put(parked, other)
    let now = t, alarm = null, init
    db.getAlarm = async () => alarm
    db.setAlarm = async value => { alarm = value }
    db.deleteAlarm = async () => { alarm = null }
    const reopen = async config => {
      const room = new MatchRoom({
        storage: db, getWebSockets: () => [], abort: assert.fail,
        blockConcurrencyWhile(task) { init = task() },
      }, config)
      await init
      return room
    }
    const envelope = config => config === batch ? { p_events: [start] } : { p_event: start }
    const seen = []
    try {
      Date.now = () => now
      Math.random = () => 0
      globalThis.fetch = async (url, request) => {
        const body = JSON.parse(request.body)
        seen.push([now, body])
        assert.equal(url.hostname, 'db.invalid')
        if (seen.length === 1) return new Response(null, {
          status: 429, headers: { 'Retry-After': '600' },
        })
        return Response.json(body.p_events ? { items: { 1: 'accepted' } } : true)
      }
      await (await reopen(from)).alarm()
      assert.deepEqual(seen, [[t, envelope(from)]])
      assert.equal(alarm, t + 60_000)
      await db.put(key(prior), prior)
      now = alarm
      const restored = await reopen(to)
      await restored.alarm()
      assert.deepEqual(seen, [[t, envelope(from)], [now, { p_event: prior }]])
      assert.equal(db.rows.has(key(prior)), false)
      now = due - 1
      await (await reopen(to)).alarm()
      assert.equal(seen.length, 2)
      assert.deepEqual(await db.get(key(start)), start)
      assert.deepEqual(await db.get(key(named)), named)
      assert.equal(alarm, due)
      now = alarm
      await (await reopen(to)).alarm()
      assert.deepEqual(seen.slice(2), [[due, envelope(to)], [due, { p_event: named }]])
      assert.equal((await db.list({ prefix: 'ranking:' })).size, 0)
      assert.deepEqual(await db.get(parked), other)
      assert.equal(await db.get('ranking-batch-retry'), undefined)
      assert.equal(await db.get('ranking-legacy-start-not-before'), undefined)
      assert.equal(alarm, null)
    } finally {
      Date.now = original.now
      Math.random = original.random
      globalThis.fetch = original.fetch
    }
  })
}

test('the latest valid start deadline wins even with both keys on disk', async () => {
  for (const config of [env, batch]) {
    for (const [at, until] of [[100, 200], [200, 100], [200, '999'], ['999', 200]]) {
      const db = memory(start)
      await db.put('ranking-batch-retry', { at, attempts: 1 })
      await db.put('ranking-legacy-start-not-before', until)
      const calls = []
      const send = async (_url, req) => {
        const body = JSON.parse(req.body)
        calls.push(body)
        return Response.json(body.p_events ? { items: { 1: 'accepted' } } : true)
      }
      assert.equal((await flushRankingEvents(db, config, send, 199)).startRetryAt, 200)
      assert.deepEqual(calls, [])
      await flushRankingEvents(db, config, send, 200)
      assert.deepEqual(calls, [config === batch ? { p_events: [start] } : { p_event: start }])
      assert.equal(db.rows.size, 0)
    }
  }
})

for (const [label, format, lateRead, slowScore, retryReceipt] of [
  ['relative deadline without a slow read', 'relative', false, false, false],
  ['relative deadline crossed in storage', 'relative', true, false, true],
  ['HTTP-date deadline crossed in storage', 'http-date', true, false, false],
  ['relative deadline crossed while sending a confirmed score', 'relative', false, true, false],
]) {
  test(label + ': a just-expired start wait re-arms the room alarm without sending early', async () => {
    const realNow = Date.now, realRandom = Math.random, realFetch = globalThis.fetch
    const t = Date.parse('2026-12-14T23:59:59.000+09:00')
    const queued = { ...start, startedAt: t }, score = { ...named, matchId: '00000000-0000-4000-8000-000000000022' }
    const db = memory(queued)
    let elapsed = 0, nextAlarm = null, init, delayRead = false
    const get = db.get
    db.get = async k => {
      if (delayRead && k === 'ranking-batch-retry') {
        delayRead = false
        elapsed += 4_000
      }
      return get(k)
    }
    db.getAlarm = async () => nextAlarm
    db.setAlarm = async at => { nextAlarm = at }
    db.deleteAlarm = async () => { nextAlarm = null }
    const ctx = { storage: db, getWebSockets: () => [], abort: assert.fail,
      blockConcurrencyWhile(task) { init = task() } }
    const reopen = async () => {
      const room = new MatchRoom(ctx, batch)
      await init
      return room
    }
    const starts = [], scores = []
    try {
      Date.now = () => t + elapsed
      Math.random = () => 0
      globalThis.fetch = async (url, request) => {
        assert.equal(url.hostname, 'db.invalid')
        assert.equal(request.method, 'POST')
        const body = JSON.parse(request.body)
        if (body.p_event) {
          scores.push([elapsed, body.p_event])
          if (slowScore) elapsed += 4_000
          return Response.json(true)
        }
        starts.push([elapsed, body.p_events])
        if (starts.length === 1) {
          elapsed += 3_500
          const header = format === 'relative' ? '600' : new Date(t + 603_000).toUTCString()
          return new Response(null, { status: 503, headers: { 'Retry-After': header } })
        }
        return Response.json({ items: { 1: retryReceipt && starts.length === 2 ? 'retry' : 'accepted' } })
      }
      await (await reopen()).alarm()
      const floor = format === 'relative' ? 603_500 : 603_000
      assert.equal((await db.get('ranking-batch-retry')).at, t + floor)
      for (let instant = 60_000; instant < 600_000; instant += 60_000) {
        elapsed = instant
        assert.equal(nextAlarm, t + instant)
        await (await reopen()).alarm()
      }
      if (slowScore) await db.put(key(score), score)
      elapsed = 600_000
      const reopened = await reopen()
      delayRead = lateRead
      await reopened.alarm()
      assert.deepEqual(starts, [[0, [queued]]])
      assert.deepEqual(await db.get(key(queued)), queued)
      assert.deepEqual(scores, slowScore ? [[600_000, score]] : [])
      const expectedWake = lateRead || slowScore ? 604_001 : floor
      assert.equal(nextAlarm, t + expectedWake, 'the expired floor must not fall back to the next full polling interval')
      elapsed = expectedWake
      const ready = await reopen()
      await Promise.all([ready.alarm(), ready.alarm()])
      assert.deepEqual(starts, [[0, [queued]], [expectedWake, [queued]]])
      if (retryReceipt) {
        assert.deepEqual(await db.get(key(queued)), queued)
        const retry = (await db.get('ranking-batch-retry')).at - t
        for (let poll = 0; poll < 3 && starts.length === 2; poll++) {
          assert.notEqual(nextAlarm, null)
          const instant = nextAlarm - t
          assert.ok(instant > elapsed && instant <= retry)
          elapsed = instant
          await (await reopen()).alarm()
        }
        assert.deepEqual(starts, [[0, [queued]], [expectedWake, [queued]], [retry, [queued]]])
      }
      assert.equal(await db.get(key(queued)), undefined)
      assert.equal(nextAlarm, null)
    } finally {
      Date.now = realNow
      Math.random = realRandom
      globalThis.fetch = realFetch
    }
  })
}
