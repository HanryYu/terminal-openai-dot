// Read-only fault injection against this script's own hosted connection.
import {once} from 'node:events';
import WebSocket from 'ws';
import {DotBackend} from '../src/backend.js';
import {AppServerRpc} from '../src/rpc.js';
import {CloudRpc} from '../src/cloud-rpc.js';
import {loadMainHistoryPage} from '../src/cloud-history.js';
import {selectedDotUrl} from '../src/settings.js';

let authStarts = 0;
const auth = new DotBackend(new AppServerRpc());
const startAuth = auth.start.bind(auth);
auth.start = async () => { authStarts++; await startAuth(); };
const sockets: WebSocket[] = [];
const methods: string[] = [];
const states: string[] = [];
const rpc = new CloudRpc(auth, {
  targetUrl: selectedDotUrl([]), retryBaseMs: 100, retryMaxMs: 1000,
  socketFactory: (url, protocols, options) => {
    const socket = new WebSocket(url, protocols, options);
    const send = socket.send.bind(socket);
    socket.send = ((value: string, ...rest: any[]) => {
      try { const frame = JSON.parse(String(value)); if (frame.method) methods.push(frame.method); } catch {}
      return (send as any)(value, ...rest);
    }) as typeof socket.send;
    sockets.push(socket); return socket;
  },
});
rpc.on('connectionState', state => states.push(state));
const backend = new DotBackend(rpc, {preserveThreadSettings: true});
let deadline: ReturnType<typeof setTimeout> | undefined;
try {
  await backend.start();
  const threadId = rpc.primary!.rootThreadId!;
  await backend.threadResume(threadId);
  const recovered = once(rpc, 'connectionState').then(async ([state]) => {
    if (state === 'connected') return;
    while ((await once(rpc, 'connectionState'))[0] !== 'connected') {}
  });
  sockets[0]!.terminate();
  await Promise.race([recovered, new Promise<never>((_, reject) => {
    deadline = setTimeout(() => reject(Error('Reconnect timed out')), 45000);
  })]);
  const page = await loadMainHistoryPage(auth, {roomId: rpc.primary!.messagingRoomId!, limit: 1});
  const turns = await backend.threadTurnsList(threadId, {limit: 1});
  console.log(JSON.stringify({
    connections: sockets.length, states, authStarts,
    initializationCount: methods.filter(method => method === 'initialize').length,
    resumeCount: methods.filter(method => method === 'thread/resume').length,
    roomHistoryReadable: page.items.length > 0,
    hostedReadSucceeded: Array.isArray(turns.data),
    turnWrites: methods.filter(method => ['turn/start', 'turn/addUserMessage', 'turn/steer'].includes(method)).length,
  }));
} catch (error) {
  console.error(JSON.stringify({error: error instanceof Error ? error.message : 'Reconnect check failed'}));
  process.exitCode = 1;
} finally { clearTimeout(deadline); backend.close(); }
