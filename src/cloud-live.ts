import {EventEmitter} from 'node:events';
import WebSocket from 'ws';
import type {DotBackend} from './backend.js';
import {getCloudCredentials} from './cloud-auth.js';

type Socket=Pick<WebSocket,'on'|'send'|'close'|'terminate'|'readyState'>;
type Options={fetch?:typeof fetch;createSocket?:(url:string)=>Socket;retryMs?:number;timeoutMs?:number};
type LiveStatus='Working'|'Ready'|'Unknown';
/** Observe room activity. The POST establishes a live subscription; it never sends a message. */
export class CloudLive extends EventEmitter {
 private stopped=true;private generation=0;private socket?:Socket;private abort?:AbortController;
 private retry?:ReturnType<typeof setTimeout>;private timeout?:ReturnType<typeof setTimeout>;
 private subscription?:string;private revision=-1;private buffered=new Map<string,any>();
 private streamStarted=false;
 constructor(private backend:DotBackend,private roomId:string,private options:Options={}){super();}
 start():void {if(!this.stopped)throw Error('Room live already started');this.stopped=false;void this.connect();}
 close():void {if(this.stopped)return;this.stopped=true;this.reset();}
 private reset():void {
  this.generation++;clearTimeout(this.retry);clearTimeout(this.timeout);this.abort?.abort();this.abort=undefined;
  const socket=this.socket;this.socket=undefined;socket?.close();
  this.subscription=undefined;this.revision=-1;this.buffered.clear();this.streamStarted=false;
 }
 private reconnect():void {
  if(this.stopped)return;
  this.reset();this.emit('status','Unknown');
  this.retry=setTimeout(()=>void this.connect(),this.options.retryMs??2000);
 }
 private async connect():Promise<void>{
  const generation=++this.generation;const current=()=>!this.stopped&&this.generation===generation;
  const abort=new AbortController();this.abort=abort;
  this.timeout=setTimeout(()=>{if(current())this.reconnect()},this.options.timeoutMs??30000);
  try{
   const credentials=await getCloudCredentials(this.backend);if(!current())return;
   const headers={authorization:`Bearer ${credentials.token}`,'ChatGPT-Account-ID':credentials.accountId};
   const response=await (this.options.fetch??fetch)(new URL('/backend-api/celsius/ws/user',credentials.backendOrigin),{headers,redirect:'error',signal:abort.signal});
   if(!response.ok)throw Error('Live ticket unavailable');
   const ticket:any=await response.json();let url:URL;
   try{url=new URL(ticket.websocket_url)}catch{throw Error('Invalid live endpoint')}
   if(url.protocol!=='wss:'||url.hostname!=='ws.chatgpt.com'||url.port||url.username||url.password)throw Error('Unsupported live endpoint');
   if(!current())return;
   const socket=(this.options.createSocket??(url=>new WebSocket(url,{followRedirects:false,handshakeTimeout:15000,maxPayload:16*1024*1024})))(url.href);this.socket=socket;
   const topic=`calpico-room-live:${this.roomId}`;
   socket.on('open',()=>{if(current())socket.send(JSON.stringify([{id:1,command:{type:'connect',presence:{state:'foreground',type:'presence'}}},{id:2,command:{type:'subscribe',topic_id:topic}}]));});
   socket.on('message',data=>{
    if(!current())return;let frames:any;try{frames=JSON.parse(data.toString())}catch{return}
    if(!Array.isArray(frames))return;
    for(const frame of frames){
     if(frame?.id===2&&frame.reply?.type==='subscribe'&&frame.reply.topic_id===topic&&!this.streamStarted){
      this.streamStarted=true;void this.openStream(credentials.backendOrigin,headers,abort.signal,generation);
     }else if(frame?.type==='message'&&frame.topic_id===topic)this.message(frame.payload);
    }
   });
   socket.on('error',()=>{if(current())socket.terminate()});
   socket.on('close',()=>{if(current())this.reconnect()});
  }catch{if(current())this.reconnect()}
 }
 private async openStream(origin:string,headers:Record<string,string>,signal:AbortSignal,generation:number):Promise<void>{
  const current=()=>!this.stopped&&this.generation===generation;
  try{
   const response=await (this.options.fetch??fetch)(new URL(`/backend-api/messaging/rooms/${encodeURIComponent(this.roomId)}/live`,origin),{method:'POST',headers:{...headers,accept:'text/event-stream'},redirect:'error',signal});
   if(!response.ok||!response.body)throw Error('Live stream unavailable');
   const reader=response.body.getReader(),decoder=new TextDecoder();let buffer='';
   while(current()){
    const chunk=await reader.read();if(chunk.done)break;
    buffer+=decoder.decode(chunk.value,{stream:true});
    if(buffer.length>262144)throw Error('Live stream event too large');
    let match:RegExpExecArray|null;
    while((match=/\r?\n\r?\n/.exec(buffer))){
     const event=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);
     const data=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).replace(/^ /,'')).join('\n');
     if(data)this.ready(data);
    }
   }
   if(current())this.reconnect();
  }catch{if(current())this.reconnect()}
 }
 private ready(data:string):void {
  let event:any;try{event=JSON.parse(data)}catch{return}
  if(event?.type!=='calpico-room-live-ready'||event.version!==1||event.room_id!==this.roomId||typeof event.subscription_id!=='string'||!event.subscription_id)return;
  if(this.subscription&&this.subscription!==event.subscription_id){this.reconnect();return;}
  const subscription:string=event.subscription_id;this.subscription=subscription;const buffered=this.buffered.get(subscription);this.buffered.clear();if(buffered)this.apply(buffered);
 }
 private message(message:any):void {
  const state=message?.payload;
  if(message?.type!=='calpico-room-live'||state?.version!==1||state.room_id!==this.roomId||typeof state.subscription_id!=='string'||!state.subscription_id||!Number.isSafeInteger(state.revision)||state.revision<0)return;
  if(!['calpico-room-live-state','calpico-room-live-error'].includes(state.type))return;
  if(this.subscription){if(state.subscription_id===this.subscription)this.apply(state);return;}
  const previous=this.buffered.get(state.subscription_id);
  if(!previous||state.revision>previous.revision)this.buffered.set(state.subscription_id,state);
  if(this.buffered.size>4)this.buffered.delete(this.buffered.keys().next().value!);
 }
 private apply(state:any):void {
  if(state.revision<=this.revision)return;
  if(state.type==='calpico-room-live-error'){this.reconnect();return;}
  if(!Array.isArray(state.threads)||state.threads.some((t:any)=>typeof t?.thread_id!=='string'||!['attaching','attached'].includes(t.stream_state)))return;
  this.revision=state.revision;clearTimeout(this.timeout);
  let status:LiveStatus='Unknown';
  if(state.threads.some((t:any)=>typeof t.turn_id==='string'&&t.turn_id.length>0&&t.turn_status==='in_progress'))status='Working';
  else if(state.threads.length>0&&state.threads.every((t:any)=>t.stream_state==='attached'&&['completed','failed','interrupted'].includes(t.turn_status)))status='Ready';
  this.emit('status',status);
 }
}
