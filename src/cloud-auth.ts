import type { DotBackend } from './backend.js';

type Fetch = typeof globalThis.fetch;
type Tbo = { id?: string; tbo_id?: string; is_primary?: boolean; active_root_thread_id?: string | null; messaging_room_id?: string | null };
type TboPage = { items?: Tbo[]; next_cursor?: string | null; nextCursor?: string | null; cursor?: string | null };
export type PrimaryDot = { count: number; hasPrimary: boolean; primaryTboId: string | null; rootThreadId: string | null; messagingRoomId: string | null };
export class CloudReadError extends Error {
  constructor(public status: number) { super(`ChatGPT discovery failed (HTTP ${status})`); this.name = 'CloudReadError'; }
}

export type CloudCredentials = { token: string; accountId: string; backendOrigin: string; accountRoutingOverride: unknown };

/** In-flight reads are shared so concurrent room streams do not rotate a token repeatedly. */
const credentialRequests=new WeakMap<DotBackend,Promise<CloudCredentials>>();
const refreshAttempts=new WeakMap<DotBackend,{token:string;at:number}>();
const refreshWindowMs=60_000;
function tokenExpiry(token:string):number|undefined {
 try {
  const parts=token.split('.');if(parts.length!==3)return;
  const payload=JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
  return typeof payload.exp==='number'&&Number.isFinite(payload.exp)?payload.exp*1000:undefined;
 }catch{return;}
}
function validateRouting(account:any):{accountId:string;backendOrigin:string;accountRoutingOverride:unknown} {
 const routing=account.workspaceRouting;
 if(!routing||typeof routing.backendOrigin!=='string'||typeof routing.chatgptAccountId!=='string'||!routing.chatgptAccountId)throw new Error('ChatGPT workspace routing is unavailable');
 let origin:URL;try{origin=new URL(routing.backendOrigin)}catch{throw new Error('Invalid ChatGPT backend origin')}
 if(origin.protocol!=='https:'||origin.hostname!=='chatgpt.com'||origin.port||origin.username||origin.password||origin.pathname!=='/'||origin.search||origin.hash)throw new Error('Unsupported ChatGPT backend origin');
 return {accountId:routing.chatgptAccountId,backendOrigin:origin.origin,accountRoutingOverride:routing.accountRoutingOverride};
}
/** Authentication material stays in memory. Managed auth refreshes only near a known expiry. */
export function getCloudCredentials(backend:DotBackend):Promise<CloudCredentials>{
 const existing=credentialRequests.get(backend);if(existing)return existing;
 const request=(async()=>{
  let routing=validateRouting(await backend.accountRead());
  const read=async()=>{
   const auth=await backend.rpc.request('getAuthStatus',{includeToken:true,refreshToken:false});
   if(!['chatgpt','chatgptAuthTokens'].includes(auth.authMethod)||typeof auth.authToken!=='string'||!auth.authToken)throw new Error('ChatGPT authentication is unavailable');
   return auth as {authMethod:string;authToken:string};
  };
  let auth=await read();const expiry=tokenExpiry(auth.authToken);
  if(expiry!==undefined&&expiry<=Date.now()+refreshWindowMs){
   if(auth.authMethod==='chatgptAuthTokens')throw new Error('External ChatGPT authentication requires token renewal');
   const previous=refreshAttempts.get(backend);
   if(previous?.token===auth.authToken&&Date.now()-previous.at<refreshWindowMs){
    if(expiry<=Date.now())throw new Error('ChatGPT authentication refresh is temporarily unavailable');
   }else{
    refreshAttempts.set(backend,{token:auth.authToken,at:Date.now()});
    routing=validateRouting(await backend.rpc.request('account/read',{refreshToken:true}));
    auth=await read();const refreshedExpiry=tokenExpiry(auth.authToken);
    refreshAttempts.set(backend,{token:auth.authToken,at:Date.now()});
    if(refreshedExpiry!==undefined&&refreshedExpiry<=Date.now())throw new Error('ChatGPT authentication refresh did not produce a valid token');
   }
  }
  return {...routing,token:auth.authToken};
 })();
 credentialRequests.set(backend,request);
 void request.finally(()=>{if(credentialRequests.get(backend)===request)credentialRequests.delete(backend)}).catch(()=>{});
 return request;
}

/** Resolve an explicit Dot URL, or discover the primary Dot when no URL is supplied. */
export async function discoverDot(backend: DotBackend, options: { targetUrl?: string; fetch?: Fetch; timeoutMs?: number } = {}): Promise<PrimaryDot> {
  let targetId: string | undefined;
  if (options.targetUrl) {
    let target: URL;
    try { target = new URL(options.targetUrl); } catch { throw new Error('Invalid Dot URL'); }
    if (target.protocol !== 'https:' || target.hostname !== 'chatgpt.com' || target.port || target.username || target.password) throw new Error('Invalid Dot URL');
    const match = /^\/dots\/([^/]+)\/?$/.exec(target.pathname);
    try { targetId = match ? decodeURIComponent(match[1]) : undefined; } catch { throw new Error('Invalid Dot URL'); }
    if (!targetId || targetId.length > 512 || !/^[A-Za-z0-9_-]+(?:~[A-Za-z0-9_-]+)?$/.test(targetId)) throw new Error('Invalid Dot URL');
  }
  const credentials = await getCloudCredentials(backend);
  const origin = new URL(credentials.backendOrigin);
  const fetcher = options.fetch ?? globalThis.fetch;
  const get = async (path: string): Promise<any> => {
    const response = await fetcher(new URL(path, origin), {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
      headers: { authorization: `Bearer ${credentials.token}`, 'ChatGPT-Account-ID': credentials.accountId, accept: 'application/json' },
    });
    if (!response.ok) throw new CloudReadError(response.status);
    return response.json();
  };
  let cursor: string | null = null; const seen = new Set<string>(); let count = 0; let primary: Tbo | undefined;
  if (targetId) {
    const selected: Tbo = await get(`/backend-api/tbo/${encodeURIComponent(targetId)}`);
    if ((selected.id ?? selected.tbo_id) !== targetId) throw new Error('Dot response does not match the requested URL');
    primary = selected; count = 1;
  }
  while (!targetId) {
    const query = new URLSearchParams({ limit: '25', include_room_preview: 'false' });
    if (cursor) query.set('cursor', cursor);
    const page: TboPage = await get(`/backend-api/tbo?${query}`);
    if (!Array.isArray(page.items)) throw new Error('Invalid ChatGPT discovery response');
    count += page.items.length;
    primary ??= page.items.find(item => item.is_primary === true);
    cursor = page.cursor ?? page.next_cursor ?? page.nextCursor ?? null;
    if (cursor && (typeof cursor !== 'string' || seen.has(cursor))) throw new Error('Invalid ChatGPT pagination cursor');
    if (cursor) seen.add(cursor);
    else break;
  }
  const primaryTboId = primary?.id ?? primary?.tbo_id ?? null;
  let rootThreadId = primary?.active_root_thread_id ?? null;
  if (primaryTboId && !rootThreadId) {
    const root = await get(`/backend-api/tbo/${encodeURIComponent(primaryTboId)}/root-thread`);
    rootThreadId = typeof root.root_thread_id === 'string' ? root.root_thread_id : null;
  }
  return { count, hasPrimary: !!primary, primaryTboId, rootThreadId, messagingRoomId: primary?.messaging_room_id ?? null };
}

/** Backward-compatible primary-Dot discovery. */
export function discoverPrimaryDot(backend: DotBackend, options: { fetch?: Fetch; timeoutMs?: number } = {}): Promise<PrimaryDot> {
  return discoverDot(backend, options);
}
