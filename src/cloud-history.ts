import type { DotBackend } from './backend.js';
import { CloudReadError, discoverPrimaryDot, getCloudCredentials } from './cloud-auth.js';
import type {RoomSenderContext} from './main-history-view.js';

export type RoomMessage = { id: string; role?: string; created_at?: string; content?: { text?: string; attachments?: unknown[] }; [key: string]: unknown };
export type MainHistoryPage = { roomId: string; items: RoomMessage[]; previousCursor: string | null; nextCursor: string | null };
/** Calpico uses role=user for both human and Dot service-account messages. */
export async function loadMainHistorySenders(backend:DotBackend,options:{roomId:string;dotId:string;fetch?:typeof fetch}):Promise<RoomSenderContext>{
  const c=await getCloudCredentials(backend);
  const get=async(path:string)=>{
    const r=await (options.fetch??fetch)(new URL(path,c.backendOrigin),{method:'GET',redirect:'error',signal:AbortSignal.timeout(15_000),headers:{authorization:`Bearer ${c.token}`,'ChatGPT-Account-ID':c.accountId,accept:'application/json'}});
    if(!r.ok)throw new CloudReadError(r.status);
    return r.json() as Promise<any>;
  };
  const [me,room]=await Promise.all([get('/backend-api/me'),get(`/backend-api/messaging/rooms/${encodeURIComponent(options.roomId)}`)]);
  if(typeof me.id!=='string'||!me.id||room.id!==options.roomId||room.aeon_id!==options.dotId||!Array.isArray(room.members))throw new Error('Dot message sender identity could not be verified');
  const assistantAccountUserIds:string[]=[...new Set<string>(room.members.filter((m:any)=>m.aeon_id===options.dotId&&typeof m.account_user_id==='string'&&m.account_user_id!==me.id).map((m:any)=>m.account_user_id))];
  if(!assistantAccountUserIds.length)throw new Error('Dot message sender is unavailable');
  return {selfAccountUserId:me.id,assistantAccountUserIds};
}
export async function discoverMainHistory(backend: DotBackend) {
  const primary = await discoverPrimaryDot(backend);
  if (!primary.messagingRoomId) throw new Error('Primary Dot has no messaging room');
  return primary;
}
export async function loadMainHistoryPage(backend: DotBackend, options: { roomId: string; before?: string | null; after?: string | null; around?: string | null; limit?: number; fetch?: typeof fetch }): Promise<MainHistoryPage> {
  const {roomId,before,after,around}=options;
  if (!roomId || [before,after,around].filter(Boolean).length>1) throw new Error('Invalid room history request');
  const limit=options.limit ?? 20;
  if (!Number.isInteger(limit) || limit<1 || limit>32) throw new Error('History limit must be between 1 and 32');
  const c=await getCloudCredentials(backend);
  const query=new URLSearchParams({limit:String(limit)});
  if(before)query.set('before',before); if(after)query.set('after',after); if(around)query.set('around',around);
  const url=new URL(`/backend-api/messaging/rooms/${encodeURIComponent(roomId)}/messages?${query}`, c.backendOrigin);
  const response=await (options.fetch??fetch)(url,{method:'GET',redirect:'error',signal:AbortSignal.timeout(15_000),headers:{authorization:`Bearer ${c.token}`,'ChatGPT-Account-ID':c.accountId,accept:'application/json'}});
  if(!response.ok)throw new CloudReadError(response.status);
  const page:any=await response.json();
  if(!Array.isArray(page.items) || page.items.some((item:any)=>typeof item.id!=='string'))throw new Error('Invalid room history response');
  return { roomId, items:page.items, previousCursor:page.prev_cursor??(!after&&!around ? page.items[0]?.id??null : null), nextCursor:page.next_cursor??(after&&page.items.length>=limit ? page.items.at(-1)?.id??null : null) };
}
