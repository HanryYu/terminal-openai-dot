import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { AppServerRpc, RpcError, type RpcId, type RpcMessage } from './rpc.js';

type Params = Record<string, unknown>;
export class DotBackend extends EventEmitter {
  readonly rpc: AppServerRpc;
  serverUserAgent: string | null = null;
  activeThreadId: string | null = null;
  activeTurnId: string | null = null;
  private turnStarting = false;
  private turnOutcomeUnknown = false;
  private completedTurns = new Set<string>();
  constructor(rpc: AppServerRpc = new AppServerRpc(), private readonly options: { preserveThreadSettings?: boolean } = {}) {
    super(); this.rpc = rpc;
    rpc.on('notification', (message: RpcMessage) => {
      const p = message.params;
      if (p?.threadId === this.activeThreadId && message.method === 'turn/started' && p.turn?.id) this.activeTurnId = p.turn.id;
      if (p?.threadId === this.activeThreadId && message.method === 'turn/completed' && p.turn?.id) {
        if (this.turnStarting) this.completedTurns.add(p.turn.id);
        if (this.activeTurnId === p.turn.id) this.activeTurnId = null;
        this.turnOutcomeUnknown = false;
      }
      this.emit('notification', message);
    });
    rpc.on('request', message => this.emit('request', message));
    rpc.on('close', error => this.emit('close', error));
    rpc.on('protocolError', error => this.emit('protocolError', error));
    rpc.on('stderr', data => this.emit('stderr', data));
  }
  async start(): Promise<void> {
    this.rpc.start();
    const init = await this.rpc.request('initialize', { clientInfo: { name: 'dot_tui', title: 'Dot TUI', version: '0.1.0' }, capabilities: { experimentalApi: true } });
    this.serverUserAgent = init.userAgent ?? null;
    this.rpc.notify('initialized');
  }
  close(): void { this.rpc.close(); }
  accountRead(): Promise<any> { return this.rpc.request('account/read', { refreshToken: false }); }
  modelList(params: Params = {}): Promise<any> { return this.rpc.request('model/list', params); }
  threadList(params: Params = {}): Promise<any> { return this.rpc.request('thread/list', params); }
  threadTurnsList(threadId: string, params: Params = {}): Promise<any> { return this.rpc.request('thread/turns/list', { ...params, threadId }); }
  threadItemsList(threadId: string, params: Params = {}): Promise<any> { return this.rpc.request('thread/items/list', { ...params, threadId }); }
  loginStart(type: 'chatgpt' | 'chatgptDeviceCode' = 'chatgpt'): Promise<any> { return this.rpc.request('account/login/start', { type }); }
  respond(id: RpcId, result: unknown): void { this.rpc.response(id, result); }
  async threadStart(params: Params = {}): Promise<any> {
    if (this.options.preserveThreadSettings) throw new Error('Creating threads is disabled in this mode');
    if (this.turnStarting || this.activeTurnId || this.turnOutcomeUnknown) throw new Error('A turn is active or its outcome is unknown');
    const result = await this.rpc.request('thread/start', { serviceName: 'codex_work_desktop', sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user', ...params });
    this.activeThreadId = result.thread.id; this.activeTurnId = null; return result;
  }
  async threadResume(threadId: string, params: Params = {}): Promise<any> {
    if (this.turnStarting || this.activeTurnId) throw new Error('A turn is already active');
    const historyParams = { excludeTurns: true, initialTurnsPage: { limit: 50, sortDirection: 'desc', itemsView: 'full' } };
    const requestParams = this.options.preserveThreadSettings
      ? { ...historyParams, threadId }
      : { sandbox: 'read-only', approvalPolicy: 'on-request', approvalsReviewer: 'user', ...historyParams, ...params, threadId };
    const result = await this.rpc.request('thread/resume', requestParams);
    this.activeThreadId = result.thread.id; this.turnOutcomeUnknown = false;
    const turns = result.initialTurnsPage?.data ?? result.thread.turns ?? [];
    this.activeTurnId = turns.findLast((turn: any) => turn.status === 'inProgress')?.id ?? null;
    return result;
  }
  async turnStart(text: string, params: Params = {}): Promise<any> {
    if (!this.activeThreadId) throw new Error('No active thread');
    if (this.turnStarting || this.activeTurnId || this.turnOutcomeUnknown) throw new Error('A turn is active or its outcome is unknown');
    this.turnStarting = true;
    try {
      const result = await this.rpc.request('turn/start', { ...params, threadId: this.activeThreadId, input: [{ type: 'text', text, text_elements: [] }], clientUserMessageId: randomUUID() });
      if (!this.completedTurns.has(result.turn.id)) this.activeTurnId = result.turn.id;
      return result;
    } catch (error) {
      // A timeout or broken transport cannot establish whether the server accepted the mutation.
      if (!(error instanceof RpcError && error.code !== undefined)) this.turnOutcomeUnknown = true;
      throw error;
    } finally { this.turnStarting = false; this.completedTurns.clear(); }
  }
  turnInterrupt(): Promise<any> {
    if (!this.activeThreadId || !this.activeTurnId) throw new Error('No active turn');
    return this.rpc.request('turn/interrupt', { threadId: this.activeThreadId, turnId: this.activeTurnId });
  }
}
