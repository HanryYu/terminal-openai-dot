import {execFile} from 'node:child_process';
import {accessSync, constants, realpathSync, statSync} from 'node:fs';
import {createRequire} from 'node:module';
import {basename, dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {findCommandOnPath} from './rex-resume.js';

type Runner = (args: string[]) => Promise<string>;
type Result = {opened: boolean; reason?: string; reattached?: boolean};
type Options = {
  parentBlock?: string;
  initialPanelBlock?: string;
  env?: NodeJS.ProcessEnv;
  projectDir?: string;
  dotUrl?: string;
  demo?: boolean;
  lang?: string;
  runner?: Runner;
  panelProcess?: boolean;
  onPaneChange?: (paneId: string | undefined) => void;
  reattachPollMs?: number;
  reattachTimeoutMs?: number;
};

const fullBlock = /^block:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SHELL_NAMES = new Set([
  'login',
  'sh',
  'ash',
  'dash',
  'bash',
  'zsh',
  'fish',
  'ksh',
  'mksh',
  'oksh',
  'pdksh',
  'yash',
  'nu',
  'nushell',
  'pwsh',
  'cmd',
]);

const parse = (s: string): any => {
  try {
    return JSON.parse(s);
  } catch {
    throw Error('Invalid Rex response');
  }
};

function sanitizedEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (!('OSC7577_TOKEN' in env)) return env;
  const copy = {...env};
  delete copy.OSC7577_TOKEN;
  return copy;
}

function defaultRunner(env: NodeJS.ProcessEnv): Runner {
  const cleanEnv = sanitizedEnv(env);
  return args =>
    new Promise((resolvePromise, reject) =>
      execFile('rex', args, {env: cleanEnv, timeout: 15000, maxBuffer: 4 * 1024 * 1024}, (error, stdout) =>
        error ? reject(Error('Rex command failed')) : resolvePromise(stdout),
      ),
    );
}

function isExecutableFile(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK);
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function resolvePanelCommand(cwd: string, env: NodeJS.ProcessEnv, args: string[]): string[] | null {
  const dotScript = resolve(cwd, 'dot');
  if (isExecutableFile(dotScript)) {
    let launcher = dotScript;
    try {
      const realDot = realpathSync(dotScript);
      const onPath = findCommandOnPath('openai-dot', env, realDot);
      if (onPath) launcher = onPath;
    } catch {
      // Fall back to direct dot script path.
    }
    return [launcher, '--panel', ...args];
  }
  let tsx: string;
  try {
    tsx = createRequire(import.meta.url).resolve('tsx/cli');
  } catch {
    return null;
  }
  const panel = resolve(cwd, 'src/rex-panel-cli.ts');
  return [process.execPath, tsx, panel, ...args];
}

function normalizeProcessName(name: unknown): string {
  if (typeof name !== 'string') return '';
  return basename(name).replace(/^-/, '').toLowerCase();
}

function classifyPaneProcess(info: any): 'panel' | 'shell' | 'other' | 'unknown' {
  if (!info || typeof info !== 'object') return 'unknown';
  if (!('foreground' in info) && !('child' in info) && !('last_exit' in info)) return 'unknown';
  const fg = info.foreground;
  if (!fg || typeof fg !== 'object') return 'shell';
  const scriptBase = typeof fg.script === 'string' ? basename(fg.script) : '';
  const name = normalizeProcessName(fg.name);
  const argv0Base = normalizeProcessName(fg.argv0);
  if (
    scriptBase === 'openai-dot' ||
    scriptBase === 'dot' ||
    scriptBase === 'rex-panel-cli.ts' ||
    name === 'openai-dot' ||
    name === 'dot' ||
    argv0Base === 'openai-dot' ||
    argv0Base === 'dot'
  ) {
    return 'panel';
  }
  if (SHELL_NAMES.has(name) || SHELL_NAMES.has(argv0Base)) return 'shell';
  return 'other';
}

const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

/** Owns only the pane created by this manager (or its exact saved pre-reload pane); never adopts an unrelated pane. */
export class RexPanelManager {
  private readonly parent: string | undefined;
  private readonly env: NodeJS.ProcessEnv;
  private readonly runner: Runner;
  private readonly opts: Options;
  private pane?: string;
  private session?: string;
  private reattachCandidate?: string;
  private opening?: Promise<Result>;
  private closing?: Promise<void>;
  private closeRequested = false;
  private uncertain = false;

  constructor(options: Options = {}) {
    this.opts = options;
    this.env = options.env ?? process.env;
    this.parent = options.parentBlock ?? this.env.REX_BLOCK;
    this.runner = options.runner ?? defaultRunner(this.env);
    if (
      options.initialPanelBlock &&
      fullBlock.test(options.initialPanelBlock) &&
      options.initialPanelBlock !== this.parent
    ) {
      this.reattachCandidate = options.initialPanelBlock;
    }
  }

  get isOpen(): boolean {
    return !!this.pane;
  }

  get paneId(): string | undefined {
    return this.pane;
  }

  private setPane(next: string | undefined): void {
    if (this.pane === next) return;
    this.pane = next;
    this.opts.onPaneChange?.(next);
  }

  async open(): Promise<Result> {
    if (this.closing) await this.closing;
    if (this.opening) return this.opening;
    if (this.uncertain) return {opened: false, reason: 'Previous panel creation outcome is unknown'};
    if (this.pane) {
      const status = await this.paneStatus();
      if (status === 'present') return {opened: true};
      if (status === 'unknown') return {opened: false, reason: 'Could not verify the existing panel'};
      this.setPane(undefined);
    }
    if (this.opts.panelProcess ?? (process.argv.includes('--parent-block') || process.argv.includes('--panel'))) {
      return {opened: false, reason: 'Panel process cannot create a panel'};
    }
    if (!this.parent || !fullBlock.test(this.parent)) {
      return {opened: false, reason: 'Rex parent pane is unavailable'};
    }
    this.closeRequested = false;
    const operation = this.create();
    this.opening = operation;
    try {
      return await operation;
    } finally {
      if (this.opening === operation) this.opening = undefined;
    }
  }

  private async tryReattach(candidate: string, sessionId: string, parentWindowId: string): Promise<boolean> {
    let inspected: any;
    try {
      inspected = parse(await this.runner(['block', 'inspect', candidate, '--json']));
    } catch {
      return false;
    }
    if (
      inspected?.session_id !== sessionId ||
      inspected?.block?.block_id !== candidate ||
      inspected?.block?.window_id !== parentWindowId ||
      inspected?.block?.label !== 'Dot-Panel'
    ) {
      return false;
    }

    const pollMs = this.opts.reattachPollMs ?? 250;
    const timeoutMs = this.opts.reattachTimeoutMs ?? 2500;
    const deadline = Date.now() + timeoutMs;

    while (!this.closeRequested) {
      let procInfo: any;
      try {
        procInfo = parse(await this.runner(['block', 'call', '-s', sessionId, '-b', candidate, 'process']));
      } catch {
        // Block may have vanished while checking.
        try {
          const check = parse(await this.runner(['block', 'inspect', candidate, '--json']));
          if (check?.block?.block_id === candidate) {
            // Block exists and matches exact saved ID + window + label, but process method unavailable.
            this.setPane(candidate);
            return true;
          }
        } catch {
          return false;
        }
        return false;
      }

      const state = classifyPaneProcess(procInfo);
      if (state === 'panel') {
        this.setPane(candidate);
        return true;
      }
      if (state === 'other') {
        // Never adopt or close a pane where the user started a different program.
        return false;
      }
      if (state === 'unknown') {
        this.setPane(candidate);
        return true;
      }
      // state === 'shell': wait briefly in case Rex is still launching the restored panel command.
      if (Date.now() >= deadline) {
        // Still an idle shell in our exact saved Dot-Panel block: close it so a fresh panel can take its place.
        try {
          await this.runner(['block', 'close', candidate]);
        } catch {
          // Best-effort cleanup of stale empty panel shell.
        }
        return false;
      }
      await delay(pollMs);
    }

    return false;
  }

  private async create(): Promise<Result> {
    let parentWindowId: string;
    try {
      const parent = parse(await this.runner(['block', 'inspect', this.parent!, '--json']));
      if (parent.block?.block_id !== this.parent || !parent.session_id || !parent.block?.window_id) throw Error();
      this.session = parent.session_id;
      parentWindowId = parent.block.window_id;
    } catch {
      return {opened: false, reason: 'Rex parent pane is unavailable'};
    }
    if (this.closeRequested) return {opened: false};

    if (this.reattachCandidate) {
      const candidate = this.reattachCandidate;
      this.reattachCandidate = undefined;
      const attached = await this.tryReattach(candidate, this.session!, parentWindowId);
      if (this.closeRequested) {
        if (attached) await this.closeOwned();
        return {opened: false};
      }
      if (attached) return {opened: true, reattached: true};
    }

    const cwd = resolve(this.opts.projectDir ?? projectRoot);
    const panelArgs = [
      ...(this.opts.demo ? ['--demo'] : this.opts.dotUrl ? ['--dot', this.opts.dotUrl] : []),
      ...(this.opts.lang ? ['--lang', this.opts.lang] : []),
      '--parent-block',
      this.parent!,
    ];
    const childArgs = resolvePanelCommand(cwd, this.env, panelArgs);
    if (!childArgs) return {opened: false, reason: 'Panel runtime is unavailable'};

    const splitCmd = [
      'split',
      '-b',
      this.parent!,
      '--split=right',
      '--ratio',
      '33',
      '--focus=false',
      '--label',
      'Dot-Panel',
      '--json',
      '--shell=none',
      '-c',
      cwd,
      ...(this.env.PATH ? ['--env', `PATH=${this.env.PATH}`] : []),
      '--',
      ...childArgs,
    ];

    let created: any;
    try {
      created = parse(await this.runner(splitCmd));
    } catch {
      this.uncertain = true;
      return {opened: false, reason: 'Panel creation outcome is unknown; check Rex before retrying'};
    }
    const ids = created?.block_ids;
    if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== 'string' || !fullBlock.test(ids[0]) || ids[0] === this.parent) {
      this.uncertain = true;
      return {opened: false, reason: 'Panel creation outcome is unknown; check Rex before retrying'};
    }
    this.setPane(ids[0]);
    // The split flag accepts integer percentages; set the exact 2:1 border via the native API.
    if (!this.closeRequested) {
      try {
        await this.runner([
          'api',
          'call',
          '-s',
          this.session!,
          'session.resize_pane',
          JSON.stringify({
            session_id: this.session,
            direction: 'horizontal',
            before_block_id: this.parent,
            after_block_id: this.pane,
            ratio: 2 / 3,
          }),
        ]);
      } catch {
        /* Older Rex versions keep the initial 67/33 layout. */
      }
    }
    if (this.closeRequested) {
      await this.closeOwned();
      return {opened: false};
    }
    return {opened: true};
  }

  private async paneStatus(): Promise<'present' | 'missing' | 'unknown'> {
    if (!this.pane || !this.session) return 'missing';
    try {
      const list = parse(await this.runner(['block', 'ls', '-s', this.session, '--json']));
      if (!Array.isArray(list.blocks)) return 'unknown';
      return list.blocks.some((b: any) => b.block_id === this.pane) ? 'present' : 'missing';
    } catch {
      return 'unknown';
    }
  }

  async toggle(): Promise<Result> {
    if (this.opening) {
      await this.close();
      return {opened: false};
    }
    if (this.pane) {
      const status = await this.paneStatus();
      if (status === 'unknown') return {opened: false, reason: 'Could not verify the existing panel'};
      if (status === 'present') {
        await this.close();
        return {opened: !!this.pane, reason: this.pane ? 'Could not close panel' : undefined};
      }
      this.setPane(undefined);
    }
    return this.open();
  }

  async focus(): Promise<boolean> {
    if ((await this.paneStatus()) !== 'present') return false;
    try {
      await this.runner(['block', 'focus', this.pane!]);
      return true;
    } catch {
      return false;
    }
  }

  async selectTab(tab: 'overview' | 'routines' | 'devices' | 'plugins'): Promise<boolean> {
    const key = {overview: 'f1', routines: 'f2', devices: 'f3', plugins: 'f4'}[tab];
    return this.sendKey(key);
  }

  async refresh(): Promise<boolean> {
    return this.sendKey('r');
  }

  private async sendKey(key: string): Promise<boolean> {
    if ((await this.paneStatus()) !== 'present') return false;
    try {
      await this.runner(['send-key', '-b', this.pane!, key]);
      return true;
    } catch {
      return false;
    }
  }

  private async closeOwned(): Promise<void> {
    const pane = this.pane;
    if (!pane) return;
    try {
      await this.runner(['block', 'close', pane]);
      if (this.pane === pane) this.setPane(undefined);
    } catch {
      /* Retain ownership if close could not be confirmed. */
    }
  }

  async close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closeRequested = true;
    const task = (async () => {
      if (this.opening) await this.opening;
      await this.closeOwned();
    })();
    this.closing = task;
    try {
      await task;
    } finally {
      if (this.closing === task) this.closing = undefined;
    }
  }
}
