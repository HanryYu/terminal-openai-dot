import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getCloudCredentials} from '../src/cloud-auth.js';
import type {DotBackend} from '../src/backend.js';
const routing={workspaceRouting:{backendOrigin:'https://chatgpt.com',chatgptAccountId:'account'}};
const token=(exp:number)=>`e30.${Buffer.from(JSON.stringify({exp})).toString('base64url')}.sig`;
function fake(tokens:string[],method='chatgpt'){
 const calls:string[]=[];let reads=0;
 const backend={accountRead:async()=>{calls.push('read');return routing},rpc:{request:async(name:string,params:any)=>{
  if(name==='account/read'){calls.push(`refresh:${params.refreshToken}`);return routing}
  calls.push(`status:${params.refreshToken}`);return {authMethod:method,authToken:tokens[Math.min(reads++,tokens.length-1)]};
 }}} as unknown as DotBackend;
 return {backend,calls};
}
test('valid and opaque tokens never trigger proactive refresh',async()=>{
 for(const value of [token(Math.floor(Date.now()/1000)+3600),'opaque']){
  const {backend,calls}=fake([value]);assert.equal((await getCloudCredentials(backend)).token,value);
  assert.deepEqual(calls,['read','status:false']);
 }
});
test('near expiry refreshes managed credentials once for concurrent calls',async()=>{
 const {backend,calls}=fake([token(Math.floor(Date.now()/1000)-1),token(Math.floor(Date.now()/1000)+3600)]);
 const [a,b]=await Promise.all([getCloudCredentials(backend),getCloudCredentials(backend)]);
 assert.equal(a.token,b.token);assert.deepEqual(calls,['read','status:false','refresh:true','status:false']);
});
test('expired external token does not start managed refresh or login',async()=>{
 const {backend,calls}=fake([token(Math.floor(Date.now()/1000)-1)],'chatgptAuthTokens');
 await assert.rejects(getCloudCredentials(backend),/requires token renewal/);assert.deepEqual(calls,['read','status:false']);
});
test('ineffective refresh is not accepted or repeated immediately',async()=>{
 const expired=token(Math.floor(Date.now()/1000)-10);const {backend,calls}=fake([expired]);
 await assert.rejects(getCloudCredentials(backend),/refresh did not produce/);
 await assert.rejects(getCloudCredentials(backend),/temporarily unavailable/);
 assert.equal(calls.filter(c=>c==='refresh:true').length,1);
});

test('same still-valid near-expiry token is not repeatedly refreshed',async()=>{
 const near=token(Math.floor(Date.now()/1000)+30);const {backend,calls}=fake([near]);
 await getCloudCredentials(backend);await getCloudCredentials(backend);
 assert.equal(calls.filter(c=>c==='refresh:true').length,1);
});
