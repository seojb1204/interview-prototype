import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MediaQueue, MediaReplies } from '../media-queue.mjs';
import { repeatedEvidence, reviewScores } from '../score-review.mjs';
import { CODES } from '../rubric.mjs';

test('withhold only repeated distinct checks across all four areas, including on archived projections', () => {
  const criterion = (code,i) => ({code,quote:i%2 ? '승객을 도왔습니다!' : '승객을도왔습니다.'});
  const item = {turnId:'t',status:'answered',score:75,criteria:CODES.filter(c=>c[1]!=='4').map(criterion)};
  assert.equal(item.criteria.length,12);
  assert.equal(repeatedEvidence(item),true);
  assert.equal(repeatedEvidence({...item,criteria:CODES.slice(0,12).map(criterion)}),false);
  assert.equal(repeatedEvidence({...item,criteria:[...item.criteria.slice(1),item.criteria[1]]}),false);
  assert.equal(repeatedEvidence({...item,criteria:item.criteria.slice(1)}),false);
  const result = {score:75,items:[item,{turnId:'ok',score:75,status:'answered',criteria:[]}]};
  const archived = JSON.stringify(result);
  const read = reviewScores(result);
  assert.equal(read.score,null);
  assert.equal(read.items[0].score,null);
  assert.equal(read.items[1].score,75);
  assert.equal(read.practiceTurnId,'t');
  assert.equal(reviewScores(read),read);
  assert.equal(JSON.stringify(result),archived);
});

test('a media ticket cannot be consumed by a different user, interview, or action or re-run a job',async () => {
  const replies = new MediaReplies(5);
  let finish, runs=0;
  const poll=(data,owner='me',id='i',action='voice-finish')=>replies.wait(owner,id,action,data,()=>{
    runs++;
    return new Promise(resolve=>{finish=resolve;});
  });
  const token=await poll({});
  assert.ok(token.mediaTicket);
  for (const args of [['other'],['me','other'],['me','i','video-finish']])
    await assert.rejects(poll(token,...args),{status:409});
  assert.deepEqual(await poll(token),token);
  finish();
  assert.equal(await poll(token),null);
  await assert.rejects(poll(token),{status:409});
  assert.equal(runs,1);
});

test('a long recording waits for both slots and releases them on failure',async()=>{
  const queue=new MediaQueue(2,2), order=[];
  let release;
  const first=queue.run(()=>new Promise(resolve=>{release=resolve;}));
  const second=queue.run(()=>{order.push(2);throw Error('test');},2);
  const third=queue.run(()=>order.push(3));
  assert.throws(()=>queue.run(()=>{}),{status:503});
  assert.deepEqual(order,[]);
  release();
  await Promise.all([first,assert.rejects(second,/test/),third]);
  assert.deepEqual(order,[2,3]);
  assert.equal(queue.busy,false);
});
