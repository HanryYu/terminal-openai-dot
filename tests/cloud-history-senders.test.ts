import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {DotBackend} from '../src/backend.js';
import {loadMainHistorySenders} from '../src/cloud-history.js';
const backend={accountRead:async()=>({workspaceRouting:{backendOrigin:'https://chatgpt.com',chatgptAccountId:'account'}}),rpc:{request:async()=>({authMethod:'chatgpt',authToken:'secret'})}} as unknown as DotBackend;
const responses=(room:any):typeof fetch=>async input=>{const path=new URL(String(input)).pathname;return Response.json(path.endsWith('/me')?{id:'self'}:room)};
const good={id:'room',aeon_id:'dot',members:[{account_user_id:'self'},{account_user_id:'bot',aeon_id:'dot'}]};
test('sender context binds room and Dot to its member',async()=>{
 assert.deepEqual(await loadMainHistorySenders(backend,{roomId:'room',dotId:'dot',fetch:responses(good)}),{selfAccountUserId:'self',assistantAccountUserIds:['bot']});
});
test('sender context rejects mismatched room, Dot, and absent assistant',async()=>{
 for(const room of [{...good,id:'other'},{...good,aeon_id:'other'},{...good,members:[{account_user_id:'self',aeon_id:'dot'}]}]){
  await assert.rejects(loadMainHistorySenders(backend,{roomId:'room',dotId:'dot',fetch:responses(room)}),/identity|unavailable/);
 }
});
