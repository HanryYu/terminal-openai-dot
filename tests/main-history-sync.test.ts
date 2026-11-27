import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MainHistorySync} from '../src/main-history-sync.js';
import {mergeRoomRows} from '../src/main-history-view.js';
import {initialView} from '../src/state.js';
import type {MainHistoryPage,RoomMessage} from '../src/cloud-history.js';
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
const page=(items:RoomMessage[],nextCursor:string|null=null):MainHistoryPage=>({roomId:'r',items,nextCursor,previousCursor:null});
test('reconnect fetches every forward page, merges live groups, and refreshes latest',async()=>{
 const calls:string[]=[];let view=initialView;
 const items=Array.from({length:45},(_,i)=>({id:`m${i+1}`,role:'user',created_at:new Date((i+1)*1000).toISOString(),content:{text:`message ${i+1}`}}));
 const fetchPage=async({after}:{after?:string})=>{
  calls.push(after??'latest');
  if(!after)return page([items[44]!,{id:'group',role:'user',created_at:new Date(46_000).toISOString(),raw_messages:[{author:{role:'assistant'},channel:'final',content:{content_type:'text',parts:['answer']}}]}]);
  const index=Number(after.slice(1));const result=items.slice(index,index+20);
  return page(result,result.length===20?result.at(-1)!.id:null);
 };
 const sync=new MainHistorySync('m1',fetchPage,rows=>{view=mergeRoomRows(view,rows)},()=>assert.fail('unexpected failure'));
 sync.request();await tick();
 assert.deepEqual(calls,['m1','m21','m41','latest']);
 assert.equal(view.rows.length,45); // 44 newer users plus the assistant group
 assert.equal(view.rows.at(-1)?.text,'answer');
 sync.request();await tick();assert.deepEqual(calls.slice(-2),['m45','latest']);sync.close();
});
test('closing during an in-flight request prevents callbacks and later fetches',async()=>{
 let resolve!:(page:MainHistoryPage)=>void,merges=0,calls=0;
 const sync=new MainHistorySync('m1',()=>{calls++;return new Promise(r=>{resolve=r})},()=>{merges++},()=>assert.fail('unexpected failure'));
 sync.request();sync.request();sync.close();resolve(page([{id:'m2'}]));await tick();
 assert.equal(calls,1);assert.equal(merges,0);
});
test('a failed page preserves the last confirmed cursor for retry',async()=>{
 const calls:string[]=[];let fail=true,failures=0;
 const sync=new MainHistorySync('m1',async({after})=>{calls.push(after??'latest');if(after==='m2'&&fail){fail=false;throw Error('offline')};return after==='m1'?page([{id:'m2'}],'m2'):page([])},()=>{},()=>{failures++});
 sync.request();await tick();sync.request();await tick();sync.close();
 assert.equal(failures,1);assert.deepEqual(calls,['m1','m2','m2','latest']);
});
