import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import WebSocket from 'ws';
import {CloudRpc} from '../src/cloud-rpc.js';
import {DotBackend} from '../src/backend.js';
import {AppServerRpc} from '../src/rpc.js';
class AuthRpc extends AppServerRpc {
 override start(){}
 override notify(){}
 override close(){}
 override async request<T=any>(method:string):Promise<T>{
  const values:Record<string,any>={initialize:{userAgent:'auth-test'},'account/read':{account:{type:'chatgpt'},workspaceRouting:{backendOrigin:'https://chatgpt.com',chatgptAccountId:'account',accountRoutingOverride:'NO_CONSTRAINT'}},getAuthStatus:{authMethod:'chatgpt',authToken:'memory-only-test-token'}};
  return values[method] as T;
 }
}
class Socket extends EventEmitter {
 readyState:number=WebSocket.OPEN;
 sent:any[]=[];
 send(body:string){const m=JSON.parse(body);this.sent.push(m);if(m.id&&m.method!=='hold')queueMicrotask(()=>this.emit('message',Buffer.from(JSON.stringify({id:m.id,result:m.method==='thread/resume'?{thread:{id:m.params.threadId}}:{method:m.method}}))));}
 ping(){queueMicrotask(()=>this.emit('pong'));}
 close(){this.readyState=WebSocket.CLOSED;this.emit('close',1000)}
 terminate(){this.close()}
}
test('hosted transport pins destination, retains auth only in memory, and never retries writes',async()=>{
 const socket=new Socket();
 const rpc=new CloudRpc(new DotBackend(new AuthRpc()),{
  discoveryOptions:{fetch:async()=>new Response(JSON.stringify({items:[{id:'dot',is_primary:true,active_root_thread_id:'main'}]}))},
  socketFactory:(url,protocols,options)=>{
   assert.equal(url,'wss://codex-cloud-backend.chatgpt.com/');
   assert.deepEqual(protocols,['codex-app-server','codex-client.dot_tui','openai-bearer.memory-only-test-token']);
   assert.equal(options.followRedirects,false);assert.equal((options.headers as any)['ChatGPT-Account-Id'],'account');
   queueMicrotask(()=>socket.emit('open'));return socket as unknown as WebSocket;
  }
 });
 rpc.start();
 const init=await rpc.request('initialize');assert.equal(init.method,'initialize');
 assert.equal(rpc.primary?.rootThreadId,'main');
 let event:any;rpc.on('notification',e=>event=e);
 socket.emit('message',Buffer.from(JSON.stringify({method:'item/agentMessage/delta',params:{threadId:'main',delta:'text'}})));
 assert.equal(event.params.delta,'text');
 await assert.rejects(rpc.request('hold',{},10),/timed out/);
 assert.equal(socket.sent.filter(m=>m.method==='hold').length,1);
 const waiting=rpc.request('hold',{},10000);await new Promise(r=>setTimeout(r,0));rpc.close();await assert.rejects(waiting,/closed/);
});

test('sign-in remains available after cloud discovery fails and local completion reaches the UI',async()=>{
 const authRpc=new AuthRpc();
 const original=authRpc.request.bind(authRpc);
 authRpc.request=async<T=any>(method:string,params:unknown={}):Promise<T>=>{
  if(method==='account/login/start'){
   assert.deepEqual(params,{type:'chatgptDeviceCode'});
   return {verificationUrl:'https://auth.openai.com/device',userCode:'DEMO'} as T;
  }
  return original<T>(method);
 };
 const rpc=new CloudRpc(new DotBackend(authRpc),{discoveryOptions:{fetch:async()=>new Response(null,{status:401})},socketFactory:()=>{throw Error('Cloud socket should not open before sign-in')}});
 const notifications:any[]=[];rpc.on('notification',message=>notifications.push(message));
 rpc.start();await assert.rejects(rpc.request('initialize'),/HTTP 401/);
 const login=await rpc.request('account/login/start',{type:'chatgptDeviceCode'});
 assert.equal(login.verificationUrl,'https://auth.openai.com/device');
 authRpc.emit('notification',{method:'account/login/completed',params:{success:true}});
 assert.equal(notifications.at(-1)?.params.success,true);
 rpc.close();authRpc.emit('notification',{method:'account/login/completed',params:{success:true}});
 assert.equal(notifications.length,1);
});


test('reconnect initializes and resumes without replaying an uncertain mutation',async()=>{
 const sockets:Socket[]=[];let authStarts=0,authReads=0;const auth=new AuthRpc();const originalStart=auth.start.bind(auth),originalRequest=auth.request.bind(auth);
 auth.start=()=>{authStarts++;originalStart()};auth.request=async<T=any>(method:string)=>{if(method==='getAuthStatus')authReads++;return originalRequest<T>(method)};
 const rpc=new CloudRpc(new DotBackend(auth),{retryBaseMs:5,retryMaxMs:10,heartbeatMs:0,discoveryOptions:{fetch:async()=>Response.json({items:[{id:'dot',is_primary:true,active_root_thread_id:'main'}]})},socketFactory:()=>{const socket=new Socket();sockets.push(socket);queueMicrotask(()=>socket.emit('open'));return socket as unknown as WebSocket}});
 const states:string[]=[];rpc.on('connectionState',s=>states.push(s));rpc.start();
 try{
  await rpc.request('initialize',{clientInfo:{name:'test'}});rpc.notify('initialized');await rpc.request('thread/resume',{threadId:'main',sandbox:'read-only'});
  const waiting=assert.rejects(rpc.request('hold',{},10000),/outcome may be unknown/);await new Promise(r=>setTimeout(r,0));sockets[0].close();await waiting;
  await assert.rejects(rpc.request('turn/start',{threadId:'main'}),/reconnecting/);
  for(let i=0;i<100&&!states.includes('connected');i++)await new Promise(r=>setTimeout(r,5));
  assert.deepEqual(states,['reconnecting','connected']);assert.equal(authStarts,1);assert.ok(authReads>=2);
  assert.deepEqual(sockets[1].sent.map(x=>x.method),['initialize','initialized','thread/resume']);
  assert.deepEqual(sockets[1].sent[0].params,{clientInfo:{name:'test'}});
  assert.deepEqual(sockets[1].sent[2].params,{threadId:'main',excludeTurns:true});
  assert.equal(sockets.flatMap(s=>s.sent).filter(x=>x.method==='hold').length,1);
  assert.equal((await rpc.request<any>('test/read')).method,'test/read');
 }finally{rpc.close()}
});

test('heartbeat detects a silent connection and close cancels reconnect',async()=>{
 const sockets:Socket[]=[];const states:string[]=[];const rpc=new CloudRpc(new DotBackend(new AuthRpc()),{retryBaseMs:50,heartbeatMs:5,discoveryOptions:{fetch:async()=>Response.json({items:[{id:'dot',is_primary:true,active_root_thread_id:'main'}]})},socketFactory:()=>{const socket=new Socket();socket.ping=()=>{};sockets.push(socket);queueMicrotask(()=>socket.emit('open'));return socket as unknown as WebSocket}});
 rpc.on('connectionState',s=>states.push(s));rpc.start();await rpc.request('initialize');rpc.notify('initialized');
 for(let i=0;i<30&&!states.includes('reconnecting');i++)await new Promise(r=>setTimeout(r,5));
 assert.deepEqual(states,['reconnecting']);rpc.close();await new Promise(r=>setTimeout(r,80));assert.equal(sockets.length,1);
});

test('failed recovery retries with fresh credentials and ignores stale socket events',async()=>{
 const sockets:Socket[]=[];let tokenCalls=0;const auth=new AuthRpc();const base=auth.request.bind(auth);
 auth.request=async<T=any>(method:string)=>{if(method==='getAuthStatus'&&++tokenCalls===3)throw Error('temporary');return base<T>(method)};
 const rpc=new CloudRpc(new DotBackend(auth),{retryBaseMs:2,retryMaxMs:4,heartbeatMs:0,discoveryOptions:{fetch:async()=>Response.json({items:[{id:'dot',is_primary:true,active_root_thread_id:'main'}]})},socketFactory:()=>{const socket=new Socket();sockets.push(socket);queueMicrotask(()=>socket.emit('open'));return socket as unknown as WebSocket}});
 const states:string[]=[];let events=0;rpc.on('connectionState',s=>states.push(s));rpc.on('notification',()=>events++);rpc.start();
 try{await rpc.request('initialize');rpc.notify('initialized');sockets[0].close();for(let i=0;i<100&&!states.includes('connected');i++)await new Promise(r=>setTimeout(r,5));assert.deepEqual(states,['reconnecting','connected']);assert.equal(tokenCalls,4);sockets[0].emit('message',Buffer.from(JSON.stringify({method:'stale',params:{}})));assert.equal(events,0);}finally{rpc.close()}
});
