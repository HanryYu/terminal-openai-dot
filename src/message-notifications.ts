import type {Row} from './state.js';

const ST = '\x1b\\';
const message = 'New message from Dot';
const rexRecord = 'id=dot-message:app=openai-dot';

/** Alert on new visible replies, never on replayed history or message revisions. */
export class MessageNotifications {
  private seen = new Set<string>();
  private focused: boolean | undefined;
  private enabled = true;
  private attention = false;
  private lastAlert = -Infinity;
  private readonly write: (value: string) => void;
  private readonly tty: boolean;
  private readonly rex: boolean;
  private readonly now: () => number;

  constructor(options: {
    write?: (value: string) => void;
    tty?: boolean;
    env?: NodeJS.ProcessEnv;
    now?: () => number;
  } = {}) {
    this.write = options.write ?? (value => { process.stdout.write(value); });
    this.tty = options.tty ?? !!process.stdout.isTTY;
    const env = options.env ?? process.env;
    this.rex = !!env.REX_BLOCK || env.TERM_PROGRAM?.toLowerCase() === 'rex';
    this.now = options.now ?? Date.now;
  }

  seed(rows: readonly Row[]): void {
    for (const row of rows) this.seen.add(row.id);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.acknowledge();
  }

  setFocused(focused: boolean): void {
    this.focused = focused;
    if (focused) this.acknowledge();
  }

  observe(rows: readonly Row[]): void {
    let newReply = false;
    for (const row of rows) {
      if (this.seen.has(row.id)) continue;
      if (row.kind === 'assistant' && !row.text.trim()) continue;
      this.seen.add(row.id);
      if (row.kind === 'assistant' && row.text.trim()) newReply = true;
    }
    if (!newReply || !this.enabled || this.focused === true || this.now() - this.lastAlert < 2000) return;
    this.alert();
  }

  acknowledge(): void {
    if (this.tty && this.rex && this.attention) {
      this.write(`\x1b]7501;state=clear:${rexRecord}${ST}`);
    }
    this.attention = false;
  }

  test(): void { this.alert('Dot notification test'); }

  private alert(body = message): void {
    if (!this.tty) return;
    this.lastAlert = this.now();
    this.attention = true;
    const notification = this.rex
      ? `\x1b]7501;state=done:${rexRecord}:msg=${Buffer.from(body).toString('base64')}${ST}`
      : `\x1b]9;${body}${ST}`;
    this.write('\x07' + notification);
  }
}
