import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {CloudLive} from '../src/cloud-live.js';
import type {DotBackend} from '../src/backend.js';
class Socket extends EventEmitter{sent:string[]=[];readyState=1;send(s:string){this.sent.push(s)}close(){this.emit('close')}terminate(){this.emit('close')}}
const backend={accountRead:async()=>({workspaceRouting:{backendOrigin:'https://chatgpt.com',chatgptAccountId:'account'}}),rpc:{request:async()=>({authMethod:'chatgpt',authToken:'secret'})}} as unknown as DotBackend;
const tick=()=>new Promise(resolve=>setTimeout(resolve,5));
const topic='calpico-room-live:room';
const state=(subscription:string,revision:number,extra:any={})=>({type:'message',topic_id:topic,payload:{type:'calpico-room-live',payload:{type:'calpico-room-live-state',version:1,room_id:'room',subscription_id:subscription,revision,threads:[{thread_id:'thread',stream_state:'attached',turn_id:'turn',turn_status:'in_progress',is_active:true}],...extra}}});
const send=(socket:Socket,frame:any)=>socket.emit('message',Buffer.from(JSON.stringify([frame])));
test('subscribes before read-only SSE, buffers pre-ready state, validates revision and subscription',async()=>{
 const socket=new Socket();let controller!:ReadableStreamDefaultController<Uint8Array>;let calls:{url:string,init?:RequestInit}[]=[];
 const fetcher:typeof fetch=async(input,init)=>{calls.push({url:String(input),init});return String(input).includes('/ws/user')?Response.json({websocket_url:'wss://ws.chatgpt.com/path?ticket=secret'}):new Response(new ReadableStream({start(c){controller=c}}),{headers:{'content-type':'text/event-stream'}})};
 const statuses:string[]=[];const live=new CloudLive(backend,'room',{fetch:fetcher,createSocket:()=>socket as any});live.on('status',s=>statuses.push(s));
 try{
  live.start();await tick();socket.emit('open');assert.equal(JSON.parse(socket.sent[0])[1].command.topic_id,topic);assert.equal(calls.length,1);
  send(socket,{id:2,reply:{type:'subscribe',topic_id:topic}});await tick();
  assert.equal(calls[1]?.init?.method,'POST');assert.equal(calls[1]?.init?.body,undefined);assert.equal(calls[1]?.url,'https://chatgpt.com/backend-api/messaging/rooms/room/live');
  send(socket,state('other',99));send(socket,state('sub',2));assert.deepEqual(statuses,[]);
  controller.enqueue(new TextEncoder().encode('data: {"type":"calpico-room-live-ready","version":1,"room_id":"room","subscription_id":"sub"}\n\n'));await tick();
  assert.deepEqual(statuses,['Working']);
  send(socket,state('other',100));send(socket,state('sub',1,{threads:[{thread_id:'t',stream_state:'attached',turn_status:'completed',is_active:false}]}));
  send(socket,state('sub',3,{threads:[{thread_id:'t',stream_state:'attached',turn_status:'completed',is_active:false,summary:['private']}]}));
  assert.deepEqual(statuses,['Working','Ready']);
  send(socket,state('sub',4,{threads:[{thread_id:'t',stream_state:'attached',turn_status:'completed',is_active:true}]}));
  send(socket,state('sub',5,{threads:[{thread_id:'t',stream_state:'attached',is_active:true}]}));
  send(socket,state('sub',6,{threads:[{thread_id:'t',stream_state:'attached',turn_status:'in_progress',is_active:true}]}));
  send(socket,state('sub',7,{threads:[]}));
  send(socket,state('sub',8,{threads:[{thread_id:'t',stream_state:'attaching'}]}));
  assert.deepEqual(statuses,['Working','Ready','Ready','Unknown','Unknown','Unknown','Unknown']);
 }finally{live.close()}
});
test('disconnect cancels the stream and reconnects; close blocks stale frames',async()=>{
 const sockets:Socket[]=[];let aborted=false;
 const fetcher:typeof fetch=async(input,init)=>String(input).includes('/ws/user')?Response.json({websocket_url:'wss://ws.chatgpt.com/x'}):new Response(new ReadableStream({start(){init?.signal?.addEventListener('abort',()=>{aborted=true})}}));
 const live=new CloudLive(backend,'room',{fetch:fetcher,createSocket:()=>{const s=new Socket();sockets.push(s);return s as any},retryMs:5});const statuses:string[]=[];live.on('status',s=>statuses.push(s));
 live.start();await tick();const first=sockets[0]!;first.emit('open');send(first,{id:2,reply:{type:'subscribe',topic_id:topic}});await tick();first.emit('close');await tick();await tick();
 assert.equal(aborted,true);assert.ok(sockets.length>=2);live.close();send(first,state('old',1));assert.deepEqual(statuses,['Unknown']);
});
test('ticket host is pinned',async()=>{
 let connected=false;const live=new CloudLive(backend,'room',{fetch:async()=>Response.json({websocket_url:'wss://evil.example/'}),createSocket:()=>{connected=true;return new Socket() as any},retryMs:10000});
 const statuses:string[]=[];live.on('status',s=>statuses.push(s));live.start();await tick();live.close();assert.equal(connected,false);assert.deepEqual(statuses,['Unknown']);
});
