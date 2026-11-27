import { randomUUID } from 'node:crypto';
import type { DotBackend } from './backend.js';
import { getCloudCredentials } from './cloud-auth.js';
import type { RoomMessage } from './cloud-history.js';

type SendOptions={selfAccountUserId:string;loadHistory:()=>Promise<RoomMessage[]>};
type Pending={requestId:string;text:string;selfAccountUserId:string;baseline:Set<string>};
export class CloudSendOutcomeUnknownError extends Error {constructor(){super('Send outcome is unknown. Check the conversation before trying again.');this.name='CloudSendOutcomeUnknownError';}}
export class CloudSendRejectedError extends Error {constructor(readonly status:number){super(`Message was rejected (HTTP ${status}).`);this.name='CloudSendRejectedError';}}
const normalize=(s:string)=>s.replace(/\r\n?/g,'\n');
/** Sends one message without automatic retries. Keep the instance until any uncertain outcome is reconciled. */
export class CloudMainSender {
 private pending:Pending|null=null;private busy=false;
 constructor(private readonly authBackend:DotBackend,private readonly roomId:string,private readonly options:{fetch?:typeof fetch;timeoutMs?:number}={}) {
  if(!roomId)throw new Error('A room is required');
 }
 private matches(item:RoomMessage,p:Pending):boolean {
  const requestId=(item as any).request_id;
  return typeof item.id==='string'&&!!item.id&&!p.baseline.has(item.id)&&(item as any).account_user_id===p.selfAccountUserId&&typeof item.content?.text==='string'&&normalize(item.content.text)===p.text&&(requestId==null||requestId===p.requestId);
 }
 async send(text:string,options:SendOptions):Promise<RoomMessage>{
  if(this.busy||this.pending)throw new CloudSendOutcomeUnknownError();
  if(!text||!options.selfAccountUserId)throw new Error('A message and verified sender are required');
  this.busy=true;
  try {
   const normalized=normalize(text);
   const baseline=new Set((await options.loadHistory()).map(item=>item.id));
   const credentials=await getCloudCredentials(this.authBackend);
   const p:Pending={requestId:randomUUID(),text:normalized,selfAccountUserId:options.selfAccountUserId,baseline};
   const body=JSON.stringify({content:{text:normalized},request_id:p.requestId,idempotency_token:p.requestId,timezone_offset_min:new Date().getTimezoneOffset()});
   const url=new URL(`/backend-api/messaging/rooms/${encodeURIComponent(this.roomId)}/messages`,credentials.backendOrigin);
   const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
   // From this point on, any transport failure may have occurred after server acceptance.
   this.pending=p;
   try {
    const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(new CloudSendOutcomeUnknownError())},this.options.timeoutMs??15000)});
    const request=(async()=>{
     const response=await (this.options.fetch??fetch)(url,{method:'POST',redirect:'error',signal:abort.signal,headers:{authorization:`Bearer ${credentials.token}`,'ChatGPT-Account-ID':credentials.accountId,'Content-Type':'application/json',accept:'application/json'},body});
     if(response.status>=400&&response.status<500&&response.status!==408)throw new CloudSendRejectedError(response.status);
     if(!response.ok)throw new CloudSendOutcomeUnknownError();
     return await response.json() as RoomMessage;
    })();
    const item=await Promise.race([request,deadline]);
    if(!this.matches(item,p))throw new CloudSendOutcomeUnknownError();
    this.pending=null;return item;
   } catch(error) {
    if(error instanceof CloudSendRejectedError){this.pending=null;throw error;}
    throw new CloudSendOutcomeUnknownError();
   } finally {if(timer)clearTimeout(timer);}
  } finally {this.busy=false;}
 }
 async reconcile(options:SendOptions):Promise<RoomMessage|null>{
  if(this.busy)throw new Error('A send or reconciliation is already running');
  const p=this.pending;if(!p)return null;
  if(options.selfAccountUserId!==p.selfAccountUserId)throw new Error('Sender identity changed');
  this.busy=true;
  try {
   const candidates=(await options.loadHistory()).filter(item=>this.matches(item,p));
   const exact=candidates.filter(item=>(item as any).request_id===p.requestId);
   const found=exact.length===1?exact[0]:exact.length===0&&candidates.length===1?candidates[0]:undefined;
   if(!found)return null;this.pending=null;return found;
  } finally {this.busy=false;}
 }
}
