import type {SymbolSet} from '../symbols.js';
import type {ThemePalette} from '../theme.js';
import {DEFAULT_UI_CONFIG} from '../ui-config.js';
import {
  composeOverlay,
  computeOverlayBounds,
  hitTestOverlay,
  type OverlayBounds,
} from './overlays.js';

export type HelpBoxBounds = OverlayBounds;

export function computeHelpBounds(columns: number, rows: number): HelpBoxBounds {
  return computeOverlayBounds(columns, rows, 'help');
}

export function composeHelpOverlay(
  baseLines: string[],
  columns: number,
  rows: number,
  palette: ThemePalette,
  symbols: SymbolSet,
  scroll: number = 0,
): {lines: string[]; bounds: HelpBoxBounds; maxScroll: number} {
  return composeOverlay(baseLines, columns, rows, {kind: 'help', scroll}, DEFAULT_UI_CONFIG, palette, symbols);
}

export function hitTestHelpOverlay(
  col1: number,
  row1: number,
  bounds: HelpBoxBounds,
): 'close' | 'inside' | 'outside' {
  const insideX = col1 >= bounds.left1 && col1 < bounds.left1 + bounds.width;
  const insideY = row1 >= bounds.top1 && row1 < bounds.top1 + bounds.height;
  if (!insideX || !insideY) return 'outside';
  if (row1 === bounds.top1 && col1 >= bounds.left1 + bounds.width - 9) return 'close';
  return 'inside';
}

export {hitTestOverlay};
