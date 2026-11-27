import type {SymbolPreset} from './ui-config.js';

export type SymbolSet = {
  brand: string;
  prompt: string;
  bandPrompt: string;
  rule: string;
  userRail: string;
  quoteRail: string;
  sepLeft: string;
  sepRight: string;
  ok: string;
  err: string;
  warn: string;
  info: string;
  busy: readonly string[];
  up: string;
  dot: string;
  bullet: string;
  box: {
    tl: string;
    tr: string;
    bl: string;
    br: string;
    h: string;
    v: string;
  };
};

const BRAILLE_SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] as const;
const ASCII_SPINNER = ['|', '/', '-', '\\'] as const;

const PRESETS: Record<SymbolPreset, SymbolSet> = {
  nerd: {
    brand: '●',
    prompt: '❯',
    bandPrompt: '╰─',
    rule: '─',
    userRail: '▎',
    quoteRail: '│',
    sepLeft: '\uE0B1',
    sepRight: '\uE0B3',
    ok: '\uF00C',
    err: '\uF00D',
    warn: '\uF12A',
    info: '\uF129',
    busy: BRAILLE_SPINNER,
    up: '↑',
    dot: '·',
    bullet: '•',
    box: {tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│'},
  },
  unicode: {
    brand: '●',
    prompt: '❯',
    bandPrompt: '╰─',
    rule: '─',
    userRail: '▎',
    quoteRail: '│',
    sepLeft: '│',
    sepRight: '│',
    ok: '✔',
    err: '✖',
    warn: '▲',
    info: 'ℹ',
    busy: BRAILLE_SPINNER,
    up: '↑',
    dot: '·',
    bullet: '•',
    box: {tl: '╭', tr: '╮', bl: '╰', br: '╯', h: '─', v: '│'},
  },
  ascii: {
    brand: '*',
    prompt: '>',
    bandPrompt: '`-',
    rule: '-',
    userRail: '|',
    quoteRail: '|',
    sepLeft: '|',
    sepRight: '|',
    ok: '+',
    err: 'x',
    warn: '!',
    info: 'i',
    busy: ASCII_SPINNER,
    up: '^',
    dot: '.',
    bullet: '*',
    box: {tl: '+', tr: '+', bl: '+', br: '+', h: '-', v: '|'},
  },
};

export function resolveSymbols(preset: SymbolPreset): SymbolSet {
  return PRESETS[preset] ?? PRESETS.nerd;
}
