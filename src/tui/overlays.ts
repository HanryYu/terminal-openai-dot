import stringWidth from 'string-width';
import {wrapText} from '../layout.js';
import type {SymbolSet} from '../symbols.js';
import type {ThemePalette} from '../theme.js';
import {
  COMPOSER_SHAPES,
  PANEL_VISIBILITIES,
  SYMBOL_PRESETS,
  THEMES,
  type UiConfig,
} from '../ui-config.js';
import {sliceAnsiWidth} from './animation.js';
import {padRight,style,truncateEllipsis} from './ansi.js';

export type OverlayState =
  | {kind: 'help'; scroll: number}
  | {kind: 'settings'; selectedIndex: number; scroll: number}
  | {kind: 'info'; title: string; lines: string[]; scroll: number};

export type OverlayBounds = {
  left1: number;
  top1: number;
  width: number;
  height: number;
};

export type SettingKey =
  | 'theme'
  | 'composerShape'
  | 'symbolPreset'
  | 'panel'
  | 'statusLineTransparent'
  | 'colorBlindMode'
  | 'hideThinkingBlock'
  | 'hideToolActivity'
  | 'tokenRate'
  | 'showProgress'
  | 'notifications';

export type SettingItemDef = {
  key: SettingKey;
  label: string;
  description: string;
  valueLabel: (config: UiConfig) => string;
  cycle: (config: UiConfig, dir?: 1 | -1) => Partial<UiConfig>;
};

function cycleEnum<T>(values: readonly T[], current: T, dir: 1 | -1 = 1): T {
  const idx = values.indexOf(current);
  return values[(idx + dir + values.length) % values.length]!;
}

export const SETTING_ITEMS: readonly SettingItemDef[] = [
  {
    key: 'theme',
    label: 'Theme',
    description: 'Color palette (titanium / light)',
    valueLabel: c => c.theme,
    cycle: (c, d = 1) => ({theme: cycleEnum(THEMES, c.theme, d)}),
  },
  {
    key: 'composerShape',
    label: 'Composer Shape',
    description: 'OMP input chrome geometry',
    valueLabel: c => c.composerShape,
    cycle: (c, d = 1) => ({composerShape: cycleEnum(COMPOSER_SHAPES, c.composerShape, d)}),
  },
  {
    key: 'symbolPreset',
    label: 'Symbol Preset',
    description: 'Icon & separator glyph set',
    valueLabel: c => c.symbolPreset,
    cycle: (c, d = 1) => ({symbolPreset: cycleEnum(SYMBOL_PRESETS, c.symbolPreset, d)}),
  },
  {
    key: 'panel',
    label: 'Side Panel',
    description: 'Right workspace panel visibility',
    valueLabel: c => c.panel,
    cycle: (c, d = 1) => ({panel: cycleEnum(PANEL_VISIBILITIES, c.panel, d)}),
  },
  {
    key: 'statusLineTransparent',
    label: 'Transparent Status Line',
    description: 'Render bottom bar without solid fill',
    valueLabel: c => (c.statusLineTransparent ? 'on' : 'off'),
    cycle: c => ({statusLineTransparent: !c.statusLineTransparent}),
  },
  {
    key: 'colorBlindMode',
    label: 'Color-Blind Mode',
    description: 'Avoid red/green-only status cues',
    valueLabel: c => (c.colorBlindMode ? 'on' : 'off'),
    cycle: c => ({colorBlindMode: !c.colorBlindMode}),
  },
  {
    key: 'hideThinkingBlock',
    label: 'Hide Thinking Block',
    description: 'Collapse reasoning summaries (Ctrl+T)',
    valueLabel: c => (c.hideThinkingBlock ? 'on' : 'off'),
    cycle: c => ({hideThinkingBlock: !c.hideThinkingBlock}),
  },
  {
    key: 'hideToolActivity',
    label: 'Hide Tool Activity',
    description: 'Hide non-error tool logs (Ctrl+O)',
    valueLabel: c => (c.hideToolActivity ? 'on' : 'off'),
    cycle: c => ({hideToolActivity: !c.hideToolActivity}),
  },
  {
    key: 'tokenRate',
    label: 'Generation Rate',
    description: 'Show streamed tok/s in status chip',
    valueLabel: c => (c.tokenRate ? 'on' : 'off'),
    cycle: c => ({tokenRate: !c.tokenRate}),
  },
  {
    key: 'showProgress',
    label: 'Terminal Progress',
    description: 'Emit OSC 9;4 progress while busy',
    valueLabel: c => (c.showProgress ? 'on' : 'off'),
    cycle: c => ({showProgress: !c.showProgress}),
  },
  {
    key: 'notifications',
    label: 'New Message Alerts',
    description: 'Terminal alert for new replies in the background',
    valueLabel: c => c.notifications ? 'on' : 'off',
    cycle: c => ({notifications: !c.notifications}),
  },

];

type HelpSection = {
  title: string;
  entries: ReadonlyArray<[string, string]>;
};

const HELP_SECTIONS: readonly HelpSection[] = [
  {
    title: 'CONVERSATION',
    entries: [
      ['/main · /threads [q] · /more', 'Switch or search Dot conversations'],
      ['/resume <n|id> · /new · /stop', 'Open, start, or interrupt a thread'],
      ['/older · /sync · /status', 'Load older history or verify send'],
      ['/details · /allow · /deny · /answer', 'Inspect and respond to approvals'],
    ],
  },
  {
    title: 'SIDE PANEL',
    entries: [
      ['Ctrl+B · /panel [on|off|auto]', 'Slide side panel open or closed'],
      ['Ctrl+P · Tab / Shift+Tab', 'Focus panel or switch tabs'],
      ['↑/↓ (j/k) · Enter · r', 'Select item, toggle detail, refresh'],
    ],
  },
  {
    title: 'SCROLL & EDITOR',
    entries: [
      ['PgUp/PgDn · Shift+↑/↓', 'Scroll the focused pane'],
      ['Home / End · Ctrl+U / Ctrl+D', 'Jump to top/latest or half-page'],
      ['Alt/Shift+Enter · Paste', 'Insert newline or multiline paste'],
      ['Ctrl+A/E/K/U/W', 'Move cursor and edit input'],
      ['/notify on|off|test', 'New reply terminal alerts'],
    ],
  },
  {
    title: 'APPEARANCE & AUTH',
    entries: [
      ['/settings · /theme · /composer', 'Open settings or switch appearance'],
      ['/symbols · /statusline · /colorblind', 'Glyph preset & status bar options'],
      ['/thinking (Ctrl+T) · /tools (Ctrl+O)', 'Toggle thinking and tool activity'],
      ['/login [device] · /open · /quit', 'Sign in, open Dia, or exit (Ctrl+C)'],
    ],
  },
];

export function computeOverlayBounds(
  columns: number,
  rows: number,
  kind: OverlayState['kind'],
): OverlayBounds {
  const maxW = kind === 'settings' ? 66 : 76;
  const preferredH = kind === 'settings' ? SETTING_ITEMS.length + 6 : 24;
  const width = Math.max(24, Math.min(columns - 4, maxW));
  const height = Math.min(Math.max(8, rows - 3), preferredH);
  const left1 = Math.max(1, Math.floor((columns - width) / 2) + 1);
  const top1 = Math.max(1, Math.floor((rows - height) / 2) + 1);
  return {left1, top1, width, height};
}

function renderModalShell(opts: {
  baseLines: string[];
  columns: number;
  rows: number;
  bounds: OverlayBounds;
  title: string;
  contentRows: string[];
  scroll: number;
  footerHint: string;
  palette: ThemePalette;
  symbols: SymbolSet;
}): {lines: string[]; bounds: OverlayBounds; maxScroll: number} {
  const {baseLines, rows, bounds, title, contentRows, scroll, footerHint, palette, symbols} = opts;
  const inner = Math.max(1, bounds.width - 4);
  const bg = palette.noColor ? undefined : palette.statusBg ?? '#0f1216';
  const borderColor = palette.borderAccent ?? palette.border;

  const bodyH = Math.max(1, bounds.height - 4);
  const maxScroll = Math.max(0, contentRows.length - bodyH);
  const clampedScroll = Math.max(0, Math.min(scroll, maxScroll));

  const titleText = ` ${symbols.brand} ${title} `;
  const closeText = ' × Esc ';
  const fillCount = Math.max(0, bounds.width - 2 - stringWidth(titleText) - stringWidth(closeText));
  const topBorder =
    style(symbols.box.tl + symbols.box.h, {fg: borderColor, bg, dim: palette.noColor}) +
    style(truncateEllipsis(titleText, Math.max(1, bounds.width - 10)), {fg: palette.accent, bg, bold: true}) +
    style(symbols.box.h.repeat(Math.max(0, fillCount - 1)), {fg: borderColor, bg, dim: palette.noColor}) +
    style(closeText, {fg: palette.muted, bg, dim: palette.noColor}) +
    style(symbols.box.tr, {fg: borderColor, bg, dim: palette.noColor});

  const divider =
    style(symbols.box.v, {fg: borderColor, bg, dim: palette.noColor}) +
    style(' ' + symbols.rule.repeat(inner) + ' ', {fg: palette.border, bg, dim: palette.noColor}) +
    style(symbols.box.v, {fg: borderColor, bg, dim: palette.noColor});

  const footerLine =
    style(symbols.box.v, {fg: borderColor, bg, dim: palette.noColor}) +
    style(' ', {bg}) +
    padRight(style(truncateEllipsis(footerHint, inner), {fg: palette.dim, bg, dim: palette.noColor}), inner, bg) +
    style(' ', {bg}) +
    style(symbols.box.v, {fg: borderColor, bg, dim: palette.noColor});

  const bottomBorder = style(
    symbols.box.bl + symbols.box.h.repeat(Math.max(0, bounds.width - 2)) + symbols.box.br,
    {fg: borderColor, bg, dim: palette.noColor},
  );

  const modalLines: string[] = [topBorder];
  for (let i = 0; i < bodyH; i++) {
    const row = contentRows[clampedScroll + i] ?? '';
    modalLines.push(
      style(symbols.box.v, {fg: borderColor, bg, dim: palette.noColor}) +
        style(' ', {bg}) +
        padRight(row, inner, bg) +
        style(' ', {bg}) +
        style(symbols.box.v, {fg: borderColor, bg, dim: palette.noColor}),
    );
  }
  modalLines.push(divider, footerLine, bottomBorder);

  const out = baseLines.slice();
  while (out.length < rows - 1) out.push('');
  const leftPadCols = bounds.left1 - 1;
  for (let i = 0; i < modalLines.length; i++) {
    const targetRow = bounds.top1 - 1 + i;
    if (targetRow < 0 || targetRow >= out.length) continue;
    const base = out[targetRow] ?? '';
    const leftPart = leftPadCols > 0 ? sliceAnsiWidth(base, leftPadCols) : '';
    out[targetRow] = leftPart + modalLines[i]!;
  }

  return {lines: out, bounds, maxScroll};
}

export function composeOverlay(
  baseLines: string[],
  columns: number,
  rows: number,
  overlay: OverlayState,
  uiConfig: UiConfig,
  palette: ThemePalette,
  symbols: SymbolSet,
): {lines: string[]; bounds: OverlayBounds; maxScroll: number} {
  const bounds = computeOverlayBounds(columns, rows, overlay.kind);
  const inner = Math.max(1, bounds.width - 4);
  const bg = palette.noColor ? undefined : palette.statusBg ?? '#0f1216';

  if (overlay.kind === 'help') {
    const contentRows: string[] = [];
    const compact = inner < 52;
    const keyColW = compact ? Math.min(22, Math.floor(inner * 0.48)) : 34;
    HELP_SECTIONS.forEach((sec, secIdx) => {
      if (secIdx > 0) contentRows.push('');
      contentRows.push(style(sec.title, {fg: palette.gold, bg, bold: true, dim: palette.noColor}));
      for (const [keys, desc] of sec.entries) {
        const gapSize = compact ? 1 : 2;
        const k = truncateEllipsis(keys, keyColW);
        const gap = Math.max(1, keyColW - stringWidth(k) + gapSize);
        const d = truncateEllipsis(desc, Math.max(1, inner - keyColW - gapSize));
        contentRows.push(
          style(k, {fg: palette.accent, bg}) +
            style(' '.repeat(gap), {bg}) +
            style(d, {fg: palette.muted, bg, dim: palette.noColor}),
        );
      }
    });
    return renderModalShell({
      baseLines,
      columns,
      rows,
      bounds,
      title: 'Help',
      contentRows,
      scroll: overlay.scroll,
      footerHint: '↑/↓ scroll · Esc, Enter or q to close',
      palette,
      symbols,
    });
  }

  if (overlay.kind === 'settings') {
    const selected = Math.max(0, Math.min(overlay.selectedIndex, SETTING_ITEMS.length - 1));
    const contentRows: string[] = SETTING_ITEMS.map((item, idx) => {
      const isSelected = idx === selected;
      const val = item.valueLabel(uiConfig);
      const valBadge = `[${val}]`;
      const lead = isSelected ? `${symbols.prompt} ` : '  ';
      const leadW = stringWidth(lead);
      const valW = stringWidth(valBadge);
      const labelBudget = Math.max(1, inner - leadW - valW - 2);
      const label = truncateEllipsis(item.label, labelBudget);
      const gap = Math.max(1, inner - leadW - stringWidth(label) - valW);
      return (
        style(lead, {fg: palette.accent, bg, bold: isSelected}) +
        style(label, {
          fg: isSelected ? palette.accent : palette.text,
          bg,
          bold: isSelected,
          inverse: isSelected && palette.noColor,
        }) +
        style(' '.repeat(gap), {bg}) +
        style(valBadge, {
          fg: isSelected ? palette.gold : palette.muted,
          bg,
          bold: isSelected,
          dim: !isSelected && palette.noColor,
        })
      );
    });
    const desc = SETTING_ITEMS[selected]?.description ?? '';
    return renderModalShell({
      baseLines,
      columns,
      rows,
      bounds,
      title: 'Settings',
      contentRows,
      scroll: overlay.scroll,
      footerHint: desc ? `${desc} · Enter toggle · Esc close` : '↑/↓ select · Enter toggle · Esc close',
      palette,
      symbols,
    });
  }

  // Generic read-only InfoOverlay (/status, /models, /threads, /apps, /details)
  const wrapped: string[] = [];
  for (const raw of overlay.lines) {
    for (const chunk of wrapText(raw, inner)) {
      wrapped.push(style(chunk, {fg: palette.text, bg}));
    }
  }
  return renderModalShell({
    baseLines,
    columns,
    rows,
    bounds,
    title: overlay.title,
    contentRows: wrapped.length ? wrapped : [style('(empty)', {fg: palette.dim, bg})],
    scroll: overlay.scroll,
    footerHint: '↑/↓ scroll · Esc, Enter or q to close',
    palette,
    symbols,
  });
}

export type OverlayHit =
  | {type: 'outside'}
  | {type: 'close'}
  | {type: 'setting'; index: number}
  | {type: 'inside'};

export function hitTestOverlay(
  col1: number,
  row1: number,
  columns: number,
  rows: number,
  overlay: OverlayState,
): OverlayHit {
  const bounds = computeOverlayBounds(columns, rows, overlay.kind);
  const insideX = col1 >= bounds.left1 && col1 < bounds.left1 + bounds.width;
  const insideY = row1 >= bounds.top1 && row1 < bounds.top1 + bounds.height;
  if (!insideX || !insideY) return {type: 'outside'};
  if (row1 === bounds.top1 && col1 >= bounds.left1 + bounds.width - 9) return {type: 'close'};
  if (overlay.kind === 'settings') {
    const bodyH = Math.max(1, bounds.height - 4);
    const maxScroll = Math.max(0, SETTING_ITEMS.length - bodyH);
    const clampedScroll = Math.max(0, Math.min(overlay.scroll, maxScroll));
    const localBodyRow = row1 - (bounds.top1 + 1);
    if (localBodyRow >= 0 && localBodyRow < bodyH) {
      const idx = clampedScroll + localBodyRow;
      if (idx >= 0 && idx < SETTING_ITEMS.length) {
        return {type: 'setting', index: idx};
      }
    }
  }
  return {type: 'inside'};
}
