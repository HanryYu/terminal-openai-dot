import { EventEmitter } from 'node:events';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';

export type RpcId = string | number;
export type RpcMessage = { id?: RpcId; method?: string; params?: any; result?: any; error?: { code: number; message: string; data?: unknown } };
export class RpcError extends Error {
  constructor(message: string, public code?: number, public data?: unknown) { super(message); this.name = 'RpcError'; }
}
type Pending = { resolve: (value: any) => void; reject: (error: Error) => void; timer: NodeJS.Timeout };
export class AppServerRpc extends EventEmitter {
  private child?: ChildProcessWithoutNullStreams;
  private lines?: Interface;
  private pending = new Map<RpcId, Pending>();
  private nextId = 1;
  private closed = false;
  readonly binary: string;
  readonly timeoutMs: number;
  constructor(options: { binary?: string; timeoutMs?: number } = {}) {
    super(); this.binary = options.binary ?? 'codex'; this.timeoutMs = options.timeoutMs ?? 30_000;
  }
  start(): void {
    if (this.child || this.closed) throw new Error('RPC has already been started or closed');
    const child = spawn(this.binary, ['app-server', '--listen', 'stdio://'], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.child = child;
    this.lines = createInterface({ input: child.stdout });
    this.lines.on('line', line => this.receive(line));
    child.stderr.on('data', data => this.emit('stderr', String(data)));
    child.on('error', error => this.finish(error));
    child.on('close', (code, signal) => this.finish(new Error(`app-server closed (code ${code}, signal ${signal})`)));
    child.stdin.on('error', error => this.finish(error));
  }
  private receive(line: string): void {
    let msg: RpcMessage;
    try { msg = JSON.parse(line); } catch { this.emit('protocolError', new Error('Invalid JSON from app-server')); return; }
    if (!msg || typeof msg !== 'object') { this.emit('protocolError', new Error('Invalid app-server message')); return; }
    if (typeof msg.method === 'string') {
      this.emit(msg.id !== undefined ? 'request' : 'notification', msg);
      return;
    }
    if (msg.id === undefined) return;
    const pending = this.pending.get(msg.id);
    if (!pending) return;
    this.pending.delete(msg.id); clearTimeout(pending.timer);
    if (msg.error) pending.reject(new RpcError(msg.error.message, msg.error.code, msg.error.data));
    else pending.resolve(msg.result);
  }
  private write(message: object): void {
    if (!this.child || this.closed || !this.child.stdin.writable) throw new Error('app-server is not connected');
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request<T = any>(method: string, params: unknown = {}, timeoutMs = this.timeoutMs): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new RpcError(`Request timed out: ${method}`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { this.write({ method, id, params }); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  notify(method: string, params?: unknown): void { this.write(params === undefined ? { method } : { method, params }); }
  response(id: RpcId, result: unknown): void { this.write({ id, result }); }
  private finish(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear(); this.lines?.close(); this.emit('close', error);
  }
  close(): void {
    if (this.closed) return;
    this.finish(new Error('app-server closed by client'));
    this.child?.stdin.end(); this.child?.kill();
  }
}
