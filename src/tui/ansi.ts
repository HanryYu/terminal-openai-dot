import stringWidth from 'string-width';

export const RESET = '\x1b[0m';
export const SYNC_START = '\x1b[?2026h';
export const SYNC_END = '\x1b[?2026l';
export const CURSOR_SHOW = '\x1b[?25h';
export const CURSOR_HIDE = '\x1b[?25l';
export const ALT_SCREEN_ENTER = '\x1b[?1049h';
export const ALT_SCREEN_EXIT = '\x1b[?1049l';
export const MOUSE_DISABLE = '\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l';
export const PASTE_ENABLE = '\x1b[?2004h';
export const PASTE_DISABLE = '\x1b[?2004l';
export const KITTY_KB_ENABLE = '\x1b[>1u';
export const KITTY_KB_DISABLE = '\x1b[<u';
export const CLEAR_LINE_RIGHT = '\x1b[K';
export const CLEAR_LINE = '\x1b[2K';
export const CLEAR_SCREEN = '\x1b[H\x1b[2J';

export function moveTo(row1: number, col1: number): string {
  return `\x1b[${Math.max(1, row1)};${Math.max(1, col1)}H`;
}

export type StyleOpts = {
  fg?: string;
  bg?: string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  inverse?: boolean;
  href?: string;
};

function parseHexRgb(hex: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m) return null;
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function isSafeHref(url?: string): url is string {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function style(text: string, opts: StyleOpts = {}): string {
  if (!text) return '';
  const codes: string[] = [];
  if (opts.bold) codes.push('1');
  if (opts.dim) codes.push('2');
  if (opts.italic) codes.push('3');
  if (opts.underline) codes.push('4');
  if (opts.inverse) codes.push('7');
  if (opts.strikethrough) codes.push('9');
  if (opts.fg) {
    const rgb = parseHexRgb(opts.fg);
    if (rgb) codes.push(`38;2;${rgb[0]};${rgb[1]};${rgb[2]}`);
  }
  if (opts.bg) {
    const rgb = parseHexRgb(opts.bg);
    if (rgb) codes.push(`48;2;${rgb[0]};${rgb[1]};${rgb[2]}`);
  }
  let out = codes.length ? `\x1b[${codes.join(';')}m${text}${RESET}` : text;
  if (isSafeHref(opts.href)) {
    out = `\x1b]8;;${opts.href}\x1b\\${out}\x1b]8;;\x1b\\`;
  }
  return out;
}

const ANSI_PATTERN = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, '');
}

export function visibleWidth(text: string): number {
  return stringWidth(stripAnsi(text));
}

const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

export function truncatePlain(value: string, width: number): string {
  if (width <= 0) return '';
  let out = '';
  for (const {segment} of segmenter.segment(value)) {
    if (stringWidth(out + segment) > width) break;
    out += segment;
  }
  return out;
}

export function truncateEllipsis(value: string, width: number): string {
  if (width <= 0) return '';
  if (stringWidth(value) <= width) return value;
  if (width === 1) return truncatePlain(value, 1);
  return truncatePlain(value, width - 1) + '…';
}

export function padRight(styled: string, targetWidth: number, bg?: string): string {
  const w = visibleWidth(styled);
  if (w >= targetWidth) return styled;
  const pad = ' '.repeat(targetWidth - w);
  return bg ? styled + style(pad, {bg}) : styled + pad;
}
