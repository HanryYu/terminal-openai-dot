import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import type { DotBackend } from './backend.js';
import { getCloudCredentials } from './cloud-auth.js';

const TOPIC = 'calpico-chatgpt-messaging';
type Socket = Pick<WebSocket, 'on' | 'send' | 'close' | 'terminate' | 'readyState'>;
type EventOptions = { fetch?: typeof fetch; createSocket?: (url: string) => Socket; retryMs?: number };

/** User-scoped room notifications. Any uncertain or missing update requests a history reload. */
export class CloudEvents extends EventEmitter {
  private socket?: Socket;
  private retry?: ReturnType<typeof setTimeout>;
  private offset?: string;
  private stopped = true;
  private generation = 0;
  constructor(private readonly backend: DotBackend, private readonly roomId: string, private readonly options: EventOptions = {}) { super(); }
  start(): void {
    if (!this.stopped) throw new Error('Room events already started');
    this.stopped = false; void this.connect();
  }
  private async connect(): Promise<void> {
    const generation = ++this.generation;
    try {
      const credentials = await getCloudCredentials(this.backend);
      const response = await (this.options.fetch ?? fetch)(new URL('/backend-api/celsius/ws/user',credentials.backendOrigin), {
        headers: {authorization:`Bearer ${credentials.token}`, 'ChatGPT-Account-ID':credentials.accountId}, redirect:'error', signal:AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error(`Room event discovery failed (HTTP ${response.status})`);
      const data: any = await response.json();
      let url: URL; try { url = new URL(data.websocket_url); } catch { throw new Error('Invalid room event endpoint'); }
      if (url.protocol !== 'wss:' || url.hostname !== 'ws.chatgpt.com' || url.port || url.username || url.password) throw new Error('Unsupported room event endpoint');
      if (this.stopped || generation !== this.generation) return;
      const ws = (this.options.createSocket ?? (url => new WebSocket(url, {followRedirects:false,handshakeTimeout:15000,maxPayload:16*1024*1024})))(url.href);
      this.socket = ws;
      ws.on('open', () => {
        if(this.stopped || this.socket!==ws) return;
        ws.send(JSON.stringify([{id:1,command:{type:'connect',presence:{state:'foreground',type:'presence'}}},{id:2,command:{type:'subscribe',topic_id:TOPIC,...this.offset?{offset:this.offset}:{}}}]));
      });
      ws.on('message', data => this.receive(data.toString()));
      ws.on('error', () => { if(this.socket===ws) ws.terminate(); });
      ws.on('close', () => { if(this.socket!==ws)return; this.socket=undefined; this.disconnected(); });
    } catch { if(!this.stopped && generation===this.generation) this.disconnected(); }
  }
  private receive(raw:string):void {
    let frames:any; try { frames=JSON.parse(raw); } catch { this.emit('resync'); return; }
    if (!Array.isArray(frames)) { this.emit('resync'); return; }
    for(const frame of frames){
      if(frame?.id===2){
        const reply=frame.reply;
        if(reply?.type!=='subscribe'||reply.topic_id!==TOPIC||typeof reply.recovered!=='boolean'){this.emit('resync');continue;}
        const hadOffset=!!this.offset;
        if(reply.recovered && Array.isArray(reply.catchups))for(const item of reply.catchups)this.handleEvent(item);
        if(typeof reply.last_offset==='string')this.offset=reply.last_offset;
        this.emit('subscribed');
        if(!hadOffset || !reply.recovered)this.emit('resync');
      } else if(frame?.type==='message' && frame.topic_id===TOPIC) this.handleEvent(frame);
    }
  }
  private handleEvent(frame:any):void {
    if(frame?.type!=='message'||frame.topic_id!==TOPIC){this.emit('resync');return;}
    if(typeof frame.offset==='string' && frame.offset)this.offset=frame.offset;
    const p=frame.payload; const data=p?.payload;
    if (!data || (typeof data.room_id !== 'string' && typeof data.room?.id !== 'string')) { this.emit('resync'); return; }
    if(data.room_id!==this.roomId && data.room?.id!==this.roomId)return;
    if(p?.type==='calpico-message-add'){
      const message=data.message;
      if(message && typeof message.id==='string' && typeof message.role==='string' && (message.role!=='assistant'||Array.isArray(message.raw_messages)))this.emit('message',this.roomId,message);
      else this.emit('resync');
    } else if(['calpico-message-update','calpico-room-update','calpico-room-metadata-update','calpico-room-leave'].includes(p?.type))this.emit('resync');
  }
  private disconnected():void {
    if(this.stopped)return;
    this.emit('resync');
    clearTimeout(this.retry); this.retry=setTimeout(()=>void this.connect(),this.options.retryMs??2000);
  }
  close():void {
    if(this.stopped)return; this.stopped=true; this.generation++; clearTimeout(this.retry);
    const ws=this.socket;this.socket=undefined;ws?.close();
  }
}
