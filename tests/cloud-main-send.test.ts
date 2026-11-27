import {test} from 'node:test';import assert from 'node:assert/strict';
import type {DotBackend} from '../src/backend.js';
import {CloudMainSender,CloudSendOutcomeUnknownError,CloudSendRejectedError} from '../src/cloud-main-send.js';
const backend={accountRead:async()=>({workspaceRouting:{backendOrigin:'https://chatgpt.com',chatgptAccountId:'account'}}),rpc:{request:async()=>({authMethod:'chatgpt',authToken:'secret'})}} as unknown as DotBackend;
const old={id:'old',account_user_id:'self',content:{text:'hello'}};
test('posts once with same UUID and confirms matching server response',async()=>{
 let calls=0;const fetcher:typeof fetch=async(input,init)=>{calls++;assert.equal(new URL(String(input)).hostname,'chatgpt.com');assert.equal(init?.method,'POST');assert.equal(init?.redirect,'error');const b=JSON.parse(String(init?.body));assert.equal(b.content.text,'hello');assert.match(b.request_id,/^[a-f0-9-]{36}$/);assert.equal(b.idempotency_token,b.request_id);assert.equal(typeof b.timezone_offset_min,'number');assert.equal('message_metadata'in b,false);assert.equal('app_attest_challenge'in b,false);return Response.json({id:'new',account_user_id:'self',request_id:b.request_id,content:{text:'hello'}})};
 const sender=new CloudMainSender(backend,'room',{fetch:fetcher});const m=await sender.send('hello',{selfAccountUserId:'self',loadHistory:async()=>[old]});assert.equal(m.id,'new');assert.equal(calls,1);
});
test('explicit rejection unlocks and never includes remote body',async()=>{
 let calls=0;const sender=new CloudMainSender(backend,'room',{fetch:async()=>{calls++;return new Response('private body',{status:403})}});const opts={selfAccountUserId:'self',loadHistory:async()=>[old]};
 await assert.rejects(sender.send('hello',opts),(e:unknown)=>e instanceof CloudSendRejectedError&&e.status===403&&!e.message.includes('private'));await assert.rejects(sender.send('hello',opts),CloudSendRejectedError);assert.equal(calls,2);
});
test('transport uncertainty blocks retries until matching new self message is reconciled',async()=>{
 let requestId='',calls=0;const sender=new CloudMainSender(backend,'room',{fetch:async(_input,init)=>{calls++;requestId=JSON.parse(String(init?.body)).request_id;throw Error('private');}});let items:any[]=[old];const opts={selfAccountUserId:'self',loadHistory:async()=>items};
 await assert.rejects(sender.send('hello',opts),CloudSendOutcomeUnknownError);await assert.rejects(sender.send('hello',opts),CloudSendOutcomeUnknownError);assert.equal(calls,1);
 items=[old,{id:'other',account_user_id:'self',request_id:'different',content:{text:'hello'}},{id:'dot',account_user_id:'bot',request_id:requestId,content:{text:'hello'}}];assert.equal(await sender.reconcile(opts),null);
 items.push({id:'new',account_user_id:'self',request_id:requestId,content:{text:'hello'}});assert.equal((await sender.reconcile(opts))?.id,'new');
});
test('timeout and invalid success retain uncertain lock',async()=>{
 for(const fetcher of [async()=>new Promise<Response>(()=>{}),async()=>Response.json({id:'new',account_user_id:'self',content:{text:'wrong'}}),async()=>new Response('',{status:500})]){
  const sender=new CloudMainSender(backend,'room',{fetch:fetcher,timeoutMs:5});const opts={selfAccountUserId:'self',loadHistory:async()=>[old]};
  await assert.rejects(sender.send('hello',opts),CloudSendOutcomeUnknownError);await assert.rejects(sender.send('hello',opts),CloudSendOutcomeUnknownError);
 }
});
