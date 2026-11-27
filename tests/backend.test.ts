import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { AppServerRpc } from '../src/rpc.js';
import { DotBackend } from '../src/backend.js';

function fakeServer() {
  const dir = mkdtempSync(join(tmpdir(), 'dot-rpc-')); const path = join(dir, 'server');
  writeFileSync(path, `#!/usr/bin/env node
const readline = require('node:readline');
const send = m => process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
 const m=JSON.parse(line); if(m.method==='initialized') return;
 if(m.method==='hang') return;
 if(m.method==='exit') return process.exit(0);
 if(m.method==='trigger') {send({method:'example/event',params:{ok:true}});send({id:'approval-1',method:'example/approval',params:{}});}
 if(m.method==='initialize') return send({id:m.id,result:{}});
 if(m.method==='thread/start' || m.method==='thread/resume') return send({id:m.id,result:{thread:{id:m.params.threadId || 'thread-1',turns:[]}, initialTurnsPage:m.method==='thread/resume'?{data:[{id:'history-1',status:'completed'}],nextCursor:'older'}:null, received:m.params}});
 if(m.method==='turn/start' && m.params.input[0].text==='TIMEOUT') return;
 if(m.method==='turn/start') {send({method:'turn/started',params:{threadId:m.params.threadId,turn:{id:'turn-1'}}});return send({id:m.id,result:{turn:{id:'turn-1'},received:m.params}})}
 if(m.method==='complete') {send({method:'turn/completed',params:{threadId:'thread-1',turn:{id:'turn-1',status:'interrupted'}}});}
 send({id:m.id,result:{received:m.params}});
});`);
  chmodSync(path, 0o755); return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('RPC routes responses, server events, approval responses, timeouts and close', async () => {
  const f = fakeServer(); const rpc = new AppServerRpc({ binary: f.path, timeoutMs: 2000 });
  try {
    rpc.start();
    const event = once(rpc, 'notification'); const request = once(rpc, 'request');
    assert.deepEqual(await rpc.request('trigger', { a: 1 }), { received: { a: 1 } });
    assert.equal((await event)[0].method, 'example/event'); assert.equal((await request)[0].id, 'approval-1');
    rpc.response('approval-1', { decision: 'accept' });
    await assert.rejects(rpc.request('hang', {}, 50), /timed out/);
    const pending = assert.rejects(rpc.request('hang', {}, 5000), /closed/); await rpc.request('exit').catch(() => {});
    await pending;
  } finally { rpc.close(); f.cleanup(); }
});

test('backend initializes, preserves policy, prevents duplicate turns and forwards events', async () => {
  const f = fakeServer(); const backend = new DotBackend(new AppServerRpc({ binary: f.path }));
  try {
    await backend.start();
    const thread = await backend.threadStart();
    assert.deepEqual(thread.received, { serviceName: 'codex_work_desktop', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user' });
    assert.equal(backend.activeThreadId, 'thread-1');
    const turn = await backend.turnStart('Hello');
    assert.equal(turn.received.input[0].text, 'Hello'); assert.match(turn.received.clientUserMessageId, /^[0-9a-f-]{36}$/);
    assert.equal(backend.activeTurnId, 'turn-1');
    await assert.rejects(backend.turnStart('duplicate'), /active/);
    assert.deepEqual((await backend.turnInterrupt()).received, { threadId: 'thread-1', turnId: 'turn-1' });
    const complete = once(backend, 'notification'); await backend.rpc.request('complete');
    assert.equal((await complete)[0].params.turn.status, 'interrupted');
    assert.equal(backend.activeTurnId, null);
    assert.deepEqual((await backend.loginStart('chatgptDeviceCode')).received, { type: 'chatgptDeviceCode' });
    const resumed = await backend.threadResume('thread-2'); assert.equal(backend.activeThreadId, 'thread-2');
    assert.equal(resumed.initialTurnsPage.nextCursor, 'older'); assert.equal(resumed.received.initialTurnsPage.itemsView, 'full');
    assert.deepEqual((await backend.threadTurnsList('thread-2', { cursor: 'older', sortDirection: 'desc' })).received, { threadId: 'thread-2', cursor: 'older', sortDirection: 'desc' });
    assert.deepEqual((await backend.threadItemsList('thread-2', { turnId: 'history-1' })).received, { threadId: 'thread-2', turnId: 'history-1' });
  } finally { backend.close(); f.cleanup(); }
});


test('unknown turn outcome blocks retries until explicit resume', async () => {
  const f = fakeServer(); const backend = new DotBackend(new AppServerRpc({ binary: f.path, timeoutMs: 800 }));
  try {
    await backend.start(); await backend.threadStart();
    await assert.rejects(backend.turnStart('TIMEOUT'), /timed out/);
    await assert.rejects(backend.turnStart('must not resend'), /unknown/);
    await assert.rejects(backend.threadStart(), /unknown/);
    await backend.threadResume('thread-1');
    const turn = await backend.turnStart('after recovery');
    assert.equal(turn.received.input[0].text, 'after recovery');
  } finally { backend.close(); f.cleanup(); }
});

test('cloud discovery follows pages and fetches the primary root without exposing authentication', async () => {
  const { discoverPrimaryDot } = await import('../src/cloud-auth.js');
  const calls: URL[] = [];
  const fakeBackend = {
    accountRead: async () => ({ workspaceRouting: { backendOrigin: 'https://chatgpt.com', chatgptAccountId: 'private-account' } }),
    rpc: { request: async () => ({ authMethod: 'chatgpt', authToken: 'private-token' }) },
  } as unknown as DotBackend;
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); calls.push(url);
    assert.equal(init?.redirect, 'error');
    assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer private-token');
    if (url.pathname.endsWith('/root-thread')) return Response.json({ root_thread_id: 'root-1' });
    return Response.json(url.searchParams.has('cursor')
      ? { items: [{ id: 'dot-1', is_primary: true }], next_cursor: null }
      : { items: [{ id: 'dot-0' }], cursor: 'next' });
  };
  assert.deepEqual(await discoverPrimaryDot(fakeBackend, { fetch: fetcher }), { count: 2, hasPrimary: true, primaryTboId: 'dot-1', rootThreadId: 'root-1', messagingRoomId: null });
  assert.equal(calls.length, 3); assert.equal(calls[1].searchParams.get('cursor'), 'next');
});

test('cloud discovery rejects unsafe origins and reports HTTP status without response body', async () => {
  const { discoverPrimaryDot, CloudReadError } = await import('../src/cloud-auth.js');
  const fakeBackend = {
    accountRead: async () => ({ workspaceRouting: { backendOrigin: 'https://example.com', chatgptAccountId: 'private-account' } }),
    rpc: { request: async () => ({ authMethod: 'chatgpt', authToken: 'private-token' }) },
  } as unknown as DotBackend;
  await assert.rejects(discoverPrimaryDot(fakeBackend), /Unsupported/);
  fakeBackend.accountRead = async () => ({ workspaceRouting: { backendOrigin: 'https://chatgpt.com', chatgptAccountId: 'private-account' } });
  await assert.rejects(discoverPrimaryDot(fakeBackend, { fetch: async () => new Response('private response', { status: 403 }) }), (error: unknown) => error instanceof CloudReadError && error.status === 403 && !error.message.includes('private'));
});


test('preserved thread mode never changes settings or starts a new thread', async () => {
  const f = fakeServer(); const backend = new DotBackend(new AppServerRpc({ binary: f.path }), { preserveThreadSettings: true });
  try {
    await backend.start();
    await assert.rejects(backend.threadStart(), /disabled/);
    const resumed = await backend.threadResume('primary', { sandbox: 'danger-full-access', model: 'unexpected' });
    assert.deepEqual(resumed.received, { threadId: 'primary', excludeTurns: true, initialTurnsPage: { limit: 50, sortDirection: 'desc', itemsView: 'full' } });
  } finally { backend.close(); f.cleanup(); }
});

test('room history reads and paginates using message ids when cursors are absent', async () => {
  const { loadMainHistoryPage } = await import('../src/cloud-history.js');
  const backend = {
    accountRead: async () => ({ workspaceRouting: { backendOrigin: 'https://chatgpt.com', chatgptAccountId: 'account' } }),
    rpc: { request: async () => ({ authMethod: 'chatgpt', authToken: 'secret' }) },
  } as unknown as DotBackend;
  let url: URL | undefined;
  const fetcher: typeof fetch = async (input, init) => { url=new URL(String(input)); assert.equal(init?.redirect,'error'); return Response.json({items:[{id:'a',role:'user'},{id:'b',role:'assistant',raw_messages:[]}],prev_cursor:null,next_cursor:null}); };
  const page=await loadMainHistoryPage(backend,{roomId:'room',before:'older',limit:2,fetch:fetcher});
  assert.equal(url?.searchParams.get('before'),'older'); assert.equal(page.previousCursor,'a'); assert.equal(page.items.length,2);
  const newer=await loadMainHistoryPage(backend,{roomId:'room',after:'b',limit:2,fetch:fetcher});
  assert.equal(newer.nextCursor,'b');
  const centered=await loadMainHistoryPage(backend,{roomId:'room',around:'assistant-id',limit:32,fetch:fetcher});
  assert.equal(url?.searchParams.get('around'),'assistant-id');
  assert.equal(centered.previousCursor,null);
  await assert.rejects(loadMainHistoryPage(backend,{roomId:'room',around:'a',before:'b',fetch:fetcher}),/Invalid/);
  await assert.rejects(loadMainHistoryPage(backend,{roomId:'room',limit:33,fetch:fetcher}),/limit/);
});

test('explicit Dot URL preserves full opaque id and never falls back to primary', async () => {
  const { discoverDot } = await import('../src/cloud-auth.js');
  const backend = {accountRead:async()=>({workspaceRouting:{backendOrigin:'https://chatgpt.com',chatgptAccountId:'account'}}),rpc:{request:async()=>({authMethod:'chatgpt',authToken:'secret'})}} as unknown as DotBackend;
  const id='12345678-1234-4234-8234-123456789abc~0123456789abcdef0123456789abcdef';
  let paths:string[]=[];
  const fetcher:typeof fetch=async input=>{const u=new URL(String(input));paths.push(u.pathname);return Response.json({id,active_root_thread_id:'root',messaging_room_id:'room'});};
  const r=await discoverDot(backend,{targetUrl:`https://chatgpt.com/dots/${id}`,fetch:fetcher});
  assert.equal(r.primaryTboId,id); assert.equal(r.rootThreadId,'root'); assert.deepEqual(paths,[`/backend-api/tbo/${id}`]);
  await assert.rejects(discoverDot(backend,{targetUrl:`https://evil.example/dots/${id}`,fetch:fetcher}),/Invalid Dot URL/);
});
