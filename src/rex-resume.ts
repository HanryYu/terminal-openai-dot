import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import {homedir} from 'node:os';
import {basename, delimiter, dirname, isAbsolute, join, resolve} from 'node:path';
import type {PanelTab} from './ui-config.js';

const ST = '\x1b\\';
const MAX_REPORT_BYTES = 2048;
const STATE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const FULL_BLOCK_RE = /^block:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f-\u009f]/;

export type MainResumeState = {
  kind: 'main';
  blockId: string;
  panelOpen: boolean;
  panelBlockId?: string;
  threadId?: string;
  isMainThread?: boolean;
  updatedAt: number;
};

export type PanelResumeState = {
  kind: 'panel';
  blockId: string;
  parentBlockId: string;
  tab?: PanelTab;
  updatedAt: number;
};

export type BlockResumeState = MainResumeState | PanelResumeState;

export type ResumeReporterOptions = {
  env?: NodeJS.ProcessEnv;
  write?: (value: string) => void;
  tty?: boolean;
  pid?: number;
  now?: () => number;
};

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function safeRealpath(filePath: string): string | undefined {
  try {
    return realpathSync(filePath);
  } catch {
    return undefined;
  }
}

/** Find an executable on PATH whose realpath matches targetRealpath (or any executable if targetRealpath is omitted). */
export function findCommandOnPath(
  name: string,
  env: NodeJS.ProcessEnv = process.env,
  targetRealpath?: string,
): string | undefined {
  const pathEnv = env.PATH;
  if (!pathEnv) return undefined;
  for (const entry of pathEnv.split(delimiter)) {
    if (!entry || !isAbsolute(entry)) continue;
    const candidate = join(entry, name);
    if (!isExecutable(candidate)) continue;
    if (!targetRealpath) return candidate;
    if (safeRealpath(candidate) === targetRealpath) return candidate;
  }
  return undefined;
}

/**
 * Resolve the executable command name/path to report in OSC 7577 argv[0].
 * Prefers bare 'openai-dot' when it resolves on PATH to the running entrypoint
 * so Rex's resume trust rule matches cleanly across symlinks and restarts.
 */
export function resolveResumeProgram(
  argv1: string | undefined = process.argv[1],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const runningReal = argv1 ? safeRealpath(argv1) : undefined;
  if (runningReal) {
    if (findCommandOnPath('openai-dot', env, runningReal)) return 'openai-dot';
    if (findCommandOnPath('dot', env, runningReal)) return 'dot';
  }
  if (argv1) {
    const base = basename(argv1);
    if (base === 'openai-dot' || base === 'dot') return base;
  }
  return 'openai-dot';
}

export function formatOsc7577Report(params: {
  token: string;
  pid: number;
  timeSec: number;
  argv: readonly string[];
  cwd?: string;
}): string | null {
  const {token, pid, timeSec, argv, cwd} = params;
  if (!token || !Number.isInteger(pid) || pid <= 0 || !Number.isInteger(timeSec) || timeSec <= 0) return null;
  if (!argv.length || argv.length > 64) return null;
  const program = argv[0];
  if (!program || CONTROL_CHAR_RE.test(program)) return null;
  const isBareName = !program.includes('/') && !program.includes('\\') && !program.startsWith('-');
  if (!isBareName && !isAbsolute(program)) return null;
  const encodedArgs: string[] = [];
  for (const arg of argv) {
    if (CONTROL_CHAR_RE.test(arg)) return null;
    encodedArgs.push(Buffer.from(arg, 'utf8').toString('base64'));
  }
  const parts = [`pid=${pid}`, `time=${timeSec}`, `argv=${encodedArgs.join(',')}`];
  if (cwd !== undefined) {
    if (!isAbsolute(cwd) || CONTROL_CHAR_RE.test(cwd)) return null;
    parts.push(`cwd=${Buffer.from(cwd, 'utf8').toString('base64')}`);
  }
  const body = parts.join(':');
  const mac = createHash('sha256').update(`${body}:${token}`, 'utf8').digest('hex');
  const sequence = `\x1b]7577;${body}:mac=${mac}${ST}`;
  if (Buffer.byteLength(sequence, 'utf8') > MAX_REPORT_BYTES) return null;
  return sequence;
}

export function formatOsc7577Clear(params: {token: string; pid: number; timeSec: number}): string | null {
  const {token, pid, timeSec} = params;
  if (!token || !Number.isInteger(pid) || pid <= 0 || !Number.isInteger(timeSec) || timeSec <= 0) return null;
  const body = `pid=${pid}:time=${timeSec}:clear=1`;
  const mac = createHash('sha256').update(`${body}:${token}`, 'utf8').digest('hex');
  return `\x1b]7577;${body}:mac=${mac}${ST}`;
}

/**
 * Captures OSC7577_TOKEN at startup and immediately deletes it from env so
 * child processes (codex app-server, rex, etc.) never inherit it.
 */
export class RexResumeReporter {
  private readonly token: string | undefined;
  private readonly write: (value: string) => void;
  private readonly tty: boolean;
  private readonly pid: number;
  private readonly now: () => number;
  private lastTimeSec = 0;

  constructor(options: ResumeReporterOptions = {}) {
    const env = options.env ?? process.env;
    const raw = env.OSC7577_TOKEN;
    this.token = typeof raw === 'string' && raw.length > 0 ? raw : undefined;
    delete env.OSC7577_TOKEN;
    this.write = options.write ?? (value => { process.stdout.write(value); });
    this.tty = options.tty ?? !!process.stdout.isTTY;
    this.pid = options.pid ?? process.pid;
    this.now = options.now ?? Date.now;
  }

  get enabled(): boolean {
    return !!this.token && this.tty;
  }

  private nextTimeSec(): number {
    const sec = Math.max(1, Math.floor(this.now() / 1000));
    this.lastTimeSec = Math.max(sec, this.lastTimeSec);
    return this.lastTimeSec;
  }

  report(argv: readonly string[], cwd?: string): boolean {
    if (!this.token || !this.tty) return false;
    const seq = formatOsc7577Report({
      token: this.token,
      pid: this.pid,
      timeSec: this.nextTimeSec(),
      argv,
      cwd,
    });
    if (!seq) return false;
    this.write(seq);
    return true;
  }

  clear(): boolean {
    if (!this.token || !this.tty) return false;
    const seq = formatOsc7577Clear({
      token: this.token,
      pid: this.pid,
      timeSec: this.nextTimeSec(),
    });
    if (!seq) return false;
    this.write(seq);
    return true;
  }
}

export function defaultResumeStateDir(env: NodeJS.ProcessEnv = process.env): string {
  const base = env.XDG_STATE_HOME && isAbsolute(env.XDG_STATE_HOME)
    ? env.XDG_STATE_HOME
    : join(homedir(), '.local', 'state');
  return join(base, 'terminal-openai-dot', 'rex-resume');
}

function stateFilePath(blockId: string, stateDir: string): string | undefined {
  if (!FULL_BLOCK_RE.test(blockId)) return undefined;
  const safeName = `${blockId.replace(':', '_').toLowerCase()}.json`;
  return resolve(stateDir, safeName);
}

export function loadBlockResumeState(
  blockId: string | undefined,
  stateDir: string = defaultResumeStateDir(),
): BlockResumeState | undefined {
  if (!blockId) return undefined;
  const filePath = stateFilePath(blockId, stateDir);
  if (!filePath) return undefined;
  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!raw || typeof raw !== 'object' || raw.blockId !== blockId) return undefined;
    if (raw.kind === 'main' && typeof raw.panelOpen === 'boolean') {
      return {
        kind: 'main',
        blockId,
        panelOpen: raw.panelOpen,
        panelBlockId: typeof raw.panelBlockId === 'string' && FULL_BLOCK_RE.test(raw.panelBlockId) ? raw.panelBlockId : undefined,
        threadId: typeof raw.threadId === 'string' && raw.threadId.length > 0 ? raw.threadId : undefined,
        isMainThread: typeof raw.isMainThread === 'boolean' ? raw.isMainThread : undefined,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
      };
    }
    if (raw.kind === 'panel' && typeof raw.parentBlockId === 'string' && FULL_BLOCK_RE.test(raw.parentBlockId)) {
      return {
        kind: 'panel',
        blockId,
        parentBlockId: raw.parentBlockId,
        tab: ['overview', 'routines', 'devices', 'plugins'].includes(raw.tab) ? raw.tab : undefined,
        updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : Date.now(),
      };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function saveBlockResumeState(
  state: BlockResumeState,
  stateDir: string = defaultResumeStateDir(),
): void {
  const filePath = stateFilePath(state.blockId, stateDir);
  if (!filePath) return;
  try {
    mkdirSync(stateDir, {recursive: true, mode: 0o700});
    try { chmodSync(stateDir, 0o700); } catch { /* Best effort on restricted filesystems. */ }
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    writeFileSync(tmpPath, JSON.stringify({...state, updatedAt: state.updatedAt || Date.now()}, null, 2) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
    });
    renameSync(tmpPath, filePath);
  } catch {
    // State persistence is best-effort and must never crash the TUI.
  }
}

export function clearBlockResumeState(
  blockId: string | undefined,
  stateDir: string = defaultResumeStateDir(),
): void {
  if (!blockId) return;
  const filePath = stateFilePath(blockId, stateDir);
  if (!filePath) return;
  try {
    unlinkSync(filePath);
  } catch {
    // Already removed or absent.
  }
}

export function markParentPanelClosed(
  parentBlockId: string | undefined,
  panelBlockId: string | undefined,
  stateDir: string = defaultResumeStateDir(),
): void {
  if (!parentBlockId) return;
  const current = loadBlockResumeState(parentBlockId, stateDir);
  if (!current || current.kind !== 'main') return;
  if (panelBlockId && current.panelBlockId && current.panelBlockId !== panelBlockId) return;
  saveBlockResumeState(
    {
      ...current,
      panelOpen: false,
      panelBlockId: undefined,
      updatedAt: Date.now(),
    },
    stateDir,
  );
}

export function pruneOldResumeStates(
  stateDir: string = defaultResumeStateDir(),
  nowMs: number = Date.now(),
  maxAgeMs: number = STATE_MAX_AGE_MS,
): void {
  try {
    for (const entry of readdirSync(stateDir)) {
      if (!entry.endsWith('.json')) continue;
      const full = join(stateDir, entry);
      try {
        const st = statSync(full);
        if (st.isFile() && nowMs - st.mtimeMs > maxAgeMs) unlinkSync(full);
      } catch {
        // Ignore single-file stat/unlink failures.
      }
    }
  } catch {
    // Missing state directory is normal on first launch.
  }
}

export const REX_RESUME_BEGIN_MARKER = '-- BEGIN openai-dot resume (managed)';
export const REX_RESUME_END_MARKER = '-- END openai-dot resume (managed)';

export const REX_RESUME_TRUST_SNIPPET = `${REX_RESUME_BEGIN_MARKER}
rex.set("resume.trust.openai_dot", {
  command = { { "openai-dot", "dot" } },
  flags = {
    ["--dot"] = { "keep", values = 1 },
    ["--demo"] = "keep",
    ["--mock"] = "keep",
    ["--lang"] = { "keep", values = 1 },
    ["--local"] = "keep",
    ["--binary"] = { "keep", values = 1 },
    ["--no-rex-panel"] = "keep",
    ["--service"] = { "keep", values = 1 },
    ["--resume"] = { "keep", values = 1 },
    ["--panel"] = "keep",
    ["--parent-block"] = { "keep", values = 1 },
  },
})
${REX_RESUME_END_MARKER}
`;

export function resolveRexConfigPath(env: NodeJS.ProcessEnv = process.env): string {
  if (env.REX_CONFIG && env.REX_CONFIG.trim().length > 0) return resolve(env.REX_CONFIG.trim());
  const configBase =
    env.XDG_CONFIG_HOME && isAbsolute(env.XDG_CONFIG_HOME)
      ? env.XDG_CONFIG_HOME
      : join(homedir(), '.config');
  return join(configBase, 'rex', 'init.lua');
}

export function isRexPresent(
  env: NodeJS.ProcessEnv = process.env,
  configPath: string = resolveRexConfigPath(env),
): boolean {
  if (env.REX_BLOCK || env.REX_SERVER || env.REX_CONFIG) return true;
  if (findCommandOnPath('rex', env)) return true;
  return existsSync(configPath) || existsSync(dirname(configPath));
}

export type SetupRexResumeResult = {
  status: 'installed' | 'updated' | 'unchanged' | 'existing' | 'skipped';
  configPath: string;
  reloaded: boolean;
  reason?: string;
};

type SyncRunner = (args: string[], env: NodeJS.ProcessEnv) => void;

function defaultSyncRunner(args: string[], env: NodeJS.ProcessEnv): void {
  execFileSync('rex', args, {env, stdio: 'pipe', timeout: 10000});
}

/**
 * Idempotently installs or updates the managed openai-dot resume trust rule
 * in Rex's init.lua, validates with `rex config check` (rolling back on error),
 * and reloads a running Rex server when available.
 */
export function setupRexResumeConfig(options: {
  ifRexOnly?: boolean;
  env?: NodeJS.ProcessEnv;
  configPath?: string;
  runRex?: SyncRunner;
  hasRexBinary?: boolean;
} = {}): SetupRexResumeResult {
  const env = options.env ?? process.env;
  const configPath = options.configPath ?? resolveRexConfigPath(env);
  const hasRex = options.hasRexBinary ?? !!findCommandOnPath('rex', env);
  const rexDetected = hasRex || isRexPresent(env, configPath);

  if (options.ifRexOnly && !rexDetected) {
    return {status: 'skipped', configPath, reloaded: false, reason: 'Rex not detected'};
  }

  const existed = existsSync(configPath);
  const previous = existed ? readFileSync(configPath, 'utf8') : '';
  const previousMode = existed ? statSync(configPath).mode & 0o777 : 0o600;
  const trimmedSnippet = REX_RESUME_TRUST_SNIPPET.trimEnd();

  const beginIdx = previous.indexOf(REX_RESUME_BEGIN_MARKER);
  const endIdx = beginIdx >= 0 ? previous.indexOf(REX_RESUME_END_MARKER, beginIdx) : -1;

  let next: string;
  let status: SetupRexResumeResult['status'];

  if (beginIdx >= 0 && endIdx >= beginIdx) {
    const endPos = endIdx + REX_RESUME_END_MARKER.length;
    next = previous.slice(0, beginIdx) + trimmedSnippet + previous.slice(endPos);
    if (!next.endsWith('\n')) next += '\n';
    status = next === previous ? 'unchanged' : 'updated';
  } else if (/resume\.trust\.openai_dot\b/.test(previous)) {
    return {status: 'existing', configPath, reloaded: false};
  } else {
    const prefix = previous.length === 0 ? '' : previous.endsWith('\n\n') ? previous : previous.endsWith('\n') ? `${previous}\n` : `${previous}\n\n`;
    next = `${prefix}${trimmedSnippet}\n`;
    status = 'installed';
  }

  if (status !== 'unchanged') {
    mkdirSync(dirname(configPath), {recursive: true});
    writeFileSync(configPath, next, {encoding: 'utf8', mode: previousMode});
    try { chmodSync(configPath, previousMode); } catch { /* Best effort. */ }
  }

  const runRex = options.runRex ?? defaultSyncRunner;
  const checkEnv: NodeJS.ProcessEnv = {...env, REX_CONFIG: configPath};
  delete checkEnv.OSC7577_TOKEN;

  if (hasRex) {
    try {
      runRex(['config', 'check'], checkEnv);
    } catch (error) {
      if (status !== 'unchanged') {
        try {
          if (existed) writeFileSync(configPath, previous, {encoding: 'utf8', mode: previousMode});
          else unlinkSync(configPath);
        } catch {
          // Best-effort rollback.
        }
      }
      throw new Error(`Rex config check failed; rolled back ${configPath}`, {cause: error});
    }

    let reloaded = false;
    try {
      runRex(['config', 'reload'], checkEnv);
      reloaded = true;
    } catch {
      // No Rex server running yet; rule will be picked up on next server start.
    }
    return {status, configPath, reloaded};
  }

  return {status, configPath, reloaded: false};
}

export type RemoveRexResumeResult = {
  status: 'removed' | 'not_found';
  configPath: string;
  reloaded: boolean;
};

/**
 * Idempotently removes only the managed openai-dot resume block from Rex's
 * init.lua, validates with `rex config check` (rolling back on error), and
 * reloads a running Rex server when available.
 */
export function removeRexResumeConfig(options: {
  env?: NodeJS.ProcessEnv;
  configPath?: string;
  runRex?: SyncRunner;
  hasRexBinary?: boolean;
} = {}): RemoveRexResumeResult {
  const env = options.env ?? process.env;
  const configPath = options.configPath ?? resolveRexConfigPath(env);
  if (!existsSync(configPath)) {
    return {status: 'not_found', configPath, reloaded: false};
  }

  const previous = readFileSync(configPath, 'utf8');
  const beginIdx = previous.indexOf(REX_RESUME_BEGIN_MARKER);
  const endIdx = beginIdx >= 0 ? previous.indexOf(REX_RESUME_END_MARKER, beginIdx) : -1;
  if (beginIdx < 0 || endIdx < beginIdx) {
    return {status: 'not_found', configPath, reloaded: false};
  }

  const previousMode = statSync(configPath).mode & 0o777;
  const before = previous.slice(0, beginIdx).replace(/\n+$/, '');
  const after = previous.slice(endIdx + REX_RESUME_END_MARKER.length).replace(/^\n+/, '');
  const next = before && after ? `${before}\n\n${after}` : before ? `${before}\n` : after ? `${after}` : '';

  writeFileSync(configPath, next, {encoding: 'utf8', mode: previousMode});
  try { chmodSync(configPath, previousMode); } catch { /* Best effort. */ }

  const hasRex = options.hasRexBinary ?? !!findCommandOnPath('rex', env);
  const runRex = options.runRex ?? defaultSyncRunner;
  const checkEnv: NodeJS.ProcessEnv = {...env, REX_CONFIG: configPath};
  delete checkEnv.OSC7577_TOKEN;

  if (hasRex) {
    try {
      runRex(['config', 'check'], checkEnv);
    } catch (error) {
      try {
        writeFileSync(configPath, previous, {encoding: 'utf8', mode: previousMode});
      } catch {
        // Best-effort rollback.
      }
      throw new Error(`Rex config check failed; rolled back ${configPath}`, {cause: error});
    }

    let reloaded = false;
    try {
      runRex(['config', 'reload'], checkEnv);
      reloaded = true;
    } catch {
      // No Rex server running yet.
    }
    return {status: 'removed', configPath, reloaded};
  }

  return {status: 'removed', configPath, reloaded: false};
}
