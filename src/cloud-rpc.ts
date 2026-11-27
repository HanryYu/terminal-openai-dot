import WebSocket from 'ws';
import {AppServerRpc,RpcError,type RpcId,type RpcMessage} from './rpc.js';
import {DotBackend} from './backend.js';
import {getCloudCredentials,discoverDot,type PrimaryDot} from './cloud-auth.js';

type Pending={resolve:(v:any)=>void;reject:(e:Error)=>void;timer:NodeJS.Timeout};
type Dependencies={targetUrl?:string;socketFactory?:typeof makeSocket;discoveryOptions?:Parameters<typeof discoverDot>[1];retryBaseMs?:number;retryMaxMs?:number;heartbeatMs?:number};
/** Independent hosted connection. In-flight requests are rejected on disconnect and never replayed. */
export class CloudRpc extends AppServerRpc {
 readonly authBackend:DotBackend;
 private cloudSocket?:WebSocket;
 private cloudReady?:Promise<void>;
 private authReady?:Promise<void>;
 private cloudPending=new Map<RpcId,Pending>();
 private cloudNext=1;
 private cloudClosed=false;
 private generation=0;
 private connected=false;
 private reconnecting=false;
 private retryTimer?:NodeJS.Timeout;
 private heartbeatTimer?:NodeJS.Timeout;
 private retryAttempt=0;
 private initializeParams:unknown;
 private initialized=false;
 private activeThreadId?:string;
 primary:PrimaryDot|null=null;
 constructor(authBackend:DotBackend,private readonly dependencies:Dependencies={}){
  super();this.authBackend=authBackend;
  authBackend.on('notification',(message:RpcMessage)=>{
   if(!this.cloudClosed&&['account/login/completed','account/updated'].includes(message.method??''))this.emit('notification',message);
  });
 }
 override start():void {
  if(this.cloudReady)throw Error('Cloud connection already started');
  this.authReady=this.authBackend.start();
  this.cloudReady=this.connectCloud(false);
  void this.cloudReady.catch(()=>{});
 }
 private async connectCloud(recovery:boolean):Promise<void>{
  const generation=++this.generation;
  await this.authReady;
  if(!this.primary){
   this.primary=await discoverDot(this.authBackend,{...this.dependencies.discoveryOptions,targetUrl:this.dependencies.targetUrl});
   if(!this.primary.hasPrimary||!this.primary.rootThreadId)throw Error('This account has no primary Dot conversation.');
  }
  const credentials=await getCloudCredentials(this.authBackend);
  if(this.cloudClosed||generation!==this.generation)throw Error('Hosted Dot closed by client');
  const headers:Record<string,string>={'ChatGPT-Account-Id':credentials.accountId,'X-OpenAI-Product-Sku':'codex'};
  if(typeof credentials.accountRoutingOverride==='string'&&credentials.accountRoutingOverride!=='NO_CONSTRAINT')headers['X-OpenAI-Account-Routing-Override']=credentials.accountRoutingOverride;
  const ws=(this.dependencies.socketFactory??makeSocket)('wss://codex-cloud-backend.chatgpt.com/',['codex-app-server','codex-client.dot_tui',`openai-bearer.${credentials.token}`],{headers,handshakeTimeout:15000,followRedirects:false,maxPayload:16*1024*1024,perMessageDeflate:false});
  this.cloudSocket=ws;
  const current=()=>!this.cloudClosed&&this.generation===generation&&this.cloudSocket===ws;
  let alive=true;
  ws.on('pong',()=>{if(current())alive=true});
  ws.on('message',data=>{
   if(!current())return;
   let msg:RpcMessage;try{msg=JSON.parse(data.toString())}catch{this.emit('protocolError',Error('Invalid hosted app-server frame'));return;}
   if(msg.method){this.emit(msg.id===undefined?'notification':'request',msg);return;}
   if(msg.id===undefined)return;
   const p=this.cloudPending.get(msg.id);if(!p)return;
   this.cloudPending.delete(msg.id);clearTimeout(p.timer);
   if(msg.error)p.reject(new RpcError(msg.error.message,msg.error.code));else p.resolve(msg.result);
  });
  let opened=false;
  await new Promise<void>((resolve,reject)=>{
   ws.once('open',()=>{if(!current()){reject(Error('Hosted Dot closed'));return}opened=true;resolve()});
   ws.once('unexpected-response',(_req,res)=>{res.resume();reject(Error(`Hosted app-server rejected access (HTTP ${res.statusCode})`));ws.terminate();});
   ws.on('error',()=>{if(!opened)reject(Error('Could not connect to hosted Dot app-server.'));else if(current())this.disconnect(ws)});
   ws.on('close',()=>{if(!opened)reject(Error('Hosted Dot connection closed during handshake.'));else if(current())this.disconnect(ws)});
  });
  if(!current())throw Error('Hosted Dot closed');
  if(recovery&&this.initialized){
   try {
    await this.sendRequest(ws,'initialize',this.initializeParams??{},this.timeoutMs);
    if(!current())throw Error('Hosted Dot disconnected');
    ws.send(JSON.stringify({method:'initialized'}));
    if(this.activeThreadId)await this.sendRequest(ws,'thread/resume',{threadId:this.activeThreadId,excludeTurns:true},this.timeoutMs);
   } catch(error){if(current()){this.cloudSocket=undefined;ws.terminate()}throw error}
  }
  if(!current())throw Error('Hosted Dot disconnected');
  this.connected=true;this.reconnecting=false;this.retryAttempt=0;
  const heartbeatMs=this.dependencies.heartbeatMs??30000;
  if(heartbeatMs>0){clearInterval(this.heartbeatTimer);this.heartbeatTimer=setInterval(()=>{if(!current())return;if(!alive){this.disconnect(ws);return}alive=false;try{ws.ping()}catch{this.disconnect(ws)}},heartbeatMs);this.heartbeatTimer.unref?.();}
  if(recovery)this.emit('connectionState','connected');
 }
 private disconnect(ws:WebSocket):void{
  if(this.cloudClosed||this.cloudSocket!==ws)return;
  this.connected=false;this.cloudSocket=undefined;clearInterval(this.heartbeatTimer);
  this.rejectPending(Error('Hosted Dot disconnected. Request outcome may be unknown.'));
  try{ws.terminate()}catch{}
  this.scheduleReconnect();
 }
 private scheduleReconnect():void{
  if(this.cloudClosed||this.retryTimer)return;
  if(!this.reconnecting){this.reconnecting=true;this.emit('connectionState','reconnecting');}
  const delay=Math.min(this.dependencies.retryMaxMs??30000,(this.dependencies.retryBaseMs??1000)*2**Math.min(this.retryAttempt++,10));
  this.retryTimer=setTimeout(()=>{this.retryTimer=undefined;void this.connectCloud(true).catch(()=>{if(!this.cloudClosed)this.scheduleReconnect()})},delay);
  this.retryTimer.unref?.();
 }
 private rejectPending(error:Error):void{for(const p of this.cloudPending.values()){clearTimeout(p.timer);p.reject(error)}this.cloudPending.clear();}
 private sendRequest<T>(ws:WebSocket,method:string,params:unknown,timeoutMs:number):Promise<T>{
  const id=`dot-tui-${this.cloudNext++}`;
  return new Promise<T>((resolve,reject)=>{
   const timer=setTimeout(()=>{this.cloudPending.delete(id);reject(new RpcError(`Request timed out: ${method}`));},timeoutMs);
   this.cloudPending.set(id,{resolve,reject,timer});
   try{if(this.cloudClosed||this.cloudSocket!==ws||ws.readyState!==WebSocket.OPEN)throw Error('Hosted Dot is disconnected');ws.send(JSON.stringify({id,method,params}));}catch(e){clearTimeout(timer);this.cloudPending.delete(id);reject(e)}
  });
 }
 override async request<T=any>(method:string,params:unknown={},timeoutMs=this.timeoutMs):Promise<T>{
  if(!this.cloudReady)throw Error('Cloud connection has not started');
  if(['account/read','getAuthStatus','configRequirements/read','account/login/start'].includes(method)){await this.authReady;return this.authBackend.rpc.request<T>(method,params,timeoutMs);}
  if(this.reconnecting)throw Error('Hosted Dot is reconnecting. Request was not sent.');
  await this.cloudReady;
  if(!this.connected||!this.cloudSocket)throw Error('Hosted Dot is disconnected. Request was not sent.');
  if(method==='initialize')this.initializeParams=params;
  const result:any=await this.sendRequest(this.cloudSocket,method,params,timeoutMs);
  if((method==='thread/start'||method==='thread/resume')&&typeof result?.thread?.id==='string')this.activeThreadId=result.thread.id;
  return result as T;
 }
 override notify(method:string,params?:unknown):void {this.writeCloud({method,...params===undefined?{}:{params}});if(method==='initialized')this.initialized=true;}
 override response(id:RpcId,result:unknown):void {this.writeCloud({id,result});}
 private writeCloud(value:object):void {
  if(this.cloudClosed||!this.connected||this.cloudSocket?.readyState!==WebSocket.OPEN)throw Error('Hosted Dot is disconnected');
  this.cloudSocket.send(JSON.stringify(value));
 }
 override close():void {
  if(this.cloudClosed)return;this.cloudClosed=true;this.connected=false;this.generation++;clearTimeout(this.retryTimer);clearInterval(this.heartbeatTimer);
  this.rejectPending(Error('Hosted Dot closed by client'));const ws=this.cloudSocket;this.cloudSocket=undefined;try{ws?.close()}catch{}this.authBackend.close();this.emit('close',Error('Hosted Dot closed by client'));
 }
}
function makeSocket(url:string,protocols:string[],options:WebSocket.ClientOptions):WebSocket{return new WebSocket(url,protocols,options);}
