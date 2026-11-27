import stringWidth from 'string-width';
import {RESET} from './ansi.js';

export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  const inv = 1 - clamped;
  return 1 - inv * inv * inv;
}

export class SlideAnimator {
  private value: number;
  private from: number;
  private target: number;
  private startedAt = 0;
  private durationMs = 0;

  constructor(
    initialOpen: boolean,
    private readonly openDurationMs: number = 210,
    private readonly closeDurationMs: number = 150,
    private readonly reducedMotion: boolean = process.env.REDUCE_MOTION === '1' || process.env.TERM === 'dumb',
  ) {
    this.value = initialOpen ? 1 : 0;
    this.from = this.value;
    this.target = this.value;
  }

  current(now: number = Date.now()): number {
    if (this.durationMs <= 0 || this.value === this.target) {
      this.value = this.target;
      return this.value;
    }
    const elapsed = Math.max(0, now - this.startedAt);
    const t = Math.min(1, elapsed / this.durationMs);
    this.value = this.from + (this.target - this.from) * easeOutCubic(t);
    if (t >= 1) {
      this.value = this.target;
      this.durationMs = 0;
    }
    return this.value;
  }

  isAnimating(now: number = Date.now()): boolean {
    this.current(now);
    return this.durationMs > 0 && this.value !== this.target;
  }

  targetOpen(): boolean {
    return this.target >= 0.5;
  }

  snap(open: boolean): void {
    this.value = open ? 1 : 0;
    this.from = this.value;
    this.target = this.value;
    this.durationMs = 0;
  }

  animateTo(open: boolean, now: number = Date.now()): boolean {
    const nextTarget = open ? 1 : 0;
    const cur = this.current(now);
    if (this.target === nextTarget && cur === nextTarget) return false;
    if (this.reducedMotion) {
      this.snap(open);
      return true;
    }
    this.from = cur;
    this.target = nextTarget;
    this.startedAt = now;
    const base = open ? this.openDurationMs : this.closeDurationMs;
    const distance = Math.abs(nextTarget - cur);
    this.durationMs = Math.max(48, Math.round(base * Math.max(0.35, distance)));
    return true;
  }
}

const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
const ANSI_TOKEN = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

/** Slice an ANSI-styled line cleanly to exact visible column width without breaking escape codes or CJK/emoji. */
export function sliceAnsiWidth(line: string, maxCols: number): string {
  if (maxCols <= 0) return '';
  let out = '';
  let used = 0;
  let hasAnsi = false;
  let index = 0;

  ANSI_TOKEN.lastIndex = 0;
  const appendPlain = (plain: string): boolean => {
    for (const {segment} of segmenter.segment(plain)) {
      const w = stringWidth(segment);
      if (used + w > maxCols) {
        if (used < maxCols) out += ' '.repeat(maxCols - used);
        used = maxCols;
        return false;
      }
      out += segment;
      used += w;
    }
    return true;
  };

  let match: RegExpExecArray | null;
  while ((match = ANSI_TOKEN.exec(line)) !== null) {
    if (match.index > index) {
      if (!appendPlain(line.slice(index, match.index))) {
        return hasAnsi ? out + RESET : out;
      }
    }
    out += match[0];
    hasAnsi = true;
    index = match.index + match[0].length;
  }
  if (index < line.length) {
    appendPlain(line.slice(index));
  }
  if (used < maxCols) {
    out += ' '.repeat(maxCols - used);
  }
  let closed = out;
  if (closed.lastIndexOf('\x1b]8;;') > closed.lastIndexOf('\x1b]8;;\x1b\\')) {
    closed += '\x1b]8;;\x1b\\';
  }
  return hasAnsi ? closed + RESET : closed;
}
