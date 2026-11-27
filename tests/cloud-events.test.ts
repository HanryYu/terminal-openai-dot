import {test} from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter,once} from 'node:events';
import {CloudEvents} from '../src/cloud-events.js';
import type {DotBackend} from '../src/backend.js';
class FakeSocket extends EventEmitter { sent:string[]=[];readyState=1;send(s:string){this.sent.push(s)} close(){this.emit('close')} terminate(){this.emit('close')} }
const backend={accountRead:async()=>({workspaceRouting:{backendOrigin:'https://chatgpt.com',chatgptAccountId:'private'}}),rpc:{request:async()=>({authMethod:'chatgpt',authToken:'secret'})}} as unknown as DotBackend;
const fetcher:typeof fetch=async()=>Response.json({websocket_url:'wss://ws.chatgpt.com/path?ticket=private'});
const tick=()=>new Promise(resolve=>setTimeout(resolve,10));
test('room subscription emits assistant messages and requests resync for missing updates',async()=>{
 const socket=new FakeSocket(); const events=new CloudEvents(backend,'room',{fetch:fetcher,createSocket:()=>socket as any});
 try{events.start();await tick();socket.emit('open');const requests=JSON.parse(socket.sent[0]);assert.equal(requests[1].command.topic_id,'calpico-chatgpt-messaging');
 const resync=once(events,'resync');socket.emit('message',Buffer.from(JSON.stringify([{id:2,reply:{type:'subscribe',topic_id:'calpico-chatgpt-messaging',recovered:false}}])));await resync;
 const received=once(events,'message');socket.emit('message',Buffer.from(JSON.stringify([{type:'message',topic_id:'calpico-chatgpt-messaging',offset:'x',payload:{type:'calpico-message-add',payload:{room_id:'room',message:{id:'m',role:'assistant',raw_messages:[]}}}}])));assert.equal((await received)[1].id,'m');
 const update=once(events,'resync');socket.emit('message',Buffer.from(JSON.stringify([{type:'message',topic_id:'calpico-chatgpt-messaging',payload:{type:'calpico-message-update',payload:{room_id:'room',message_id:'m'}}}])));await update;
 const disconnected=once(events,'resync');socket.emit('close');await disconnected;
 }finally{events.close()}
});
test('event ticket rejects untrusted websocket host and never connects',async()=>{
 let connected=false;const e=new CloudEvents(backend,'room',{fetch:async()=>Response.json({websocket_url:'wss://evil.example/x'}),createSocket:()=>{connected=true;return new FakeSocket() as any},retryMs:60000});
 try {const resync=once(e,'resync');e.start();await resync;assert.equal(connected,false)}finally{e.close()}
});
