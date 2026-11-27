import {readFileSync,writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

export type ThemeName = 'titanium' | 'light';
export type SymbolPreset = 'nerd' | 'unicode' | 'ascii';
export type ComposerShape = 'claude' | 'band' | 'box' | 'borderless' | 'rule';
export type PanelVisibility = 'auto' | 'on' | 'off';
export type PanelTab = 'overview' | 'routines' | 'devices' | 'plugins';

export type UiConfig = {
  theme: ThemeName;
  symbolPreset: SymbolPreset;
  composerShape: ComposerShape;
  statusLineTransparent: boolean;
  colorBlindMode: boolean;
  hideThinkingBlock: boolean;
  hideToolActivity: boolean;
  tokenRate: boolean;
  showProgress: boolean;
  notifications: boolean;
  panel: PanelVisibility;
  panelTab: PanelTab;
};

export const THEMES: readonly ThemeName[] = ['titanium', 'light'];
export const SYMBOL_PRESETS: readonly SymbolPreset[] = ['nerd', 'unicode', 'ascii'];
export const COMPOSER_SHAPES: readonly ComposerShape[] = ['claude', 'band', 'box', 'borderless', 'rule'];
export const PANEL_VISIBILITIES: readonly PanelVisibility[] = ['auto', 'on', 'off'];
export const PANEL_TABS: readonly PanelTab[] = ['overview', 'routines', 'devices', 'plugins'];

export const DEFAULT_UI_CONFIG: UiConfig = {
  theme: 'titanium',
  symbolPreset: 'nerd',
  composerShape: 'claude',
  statusLineTransparent: true,
  colorBlindMode: true,
  hideThinkingBlock: true,
  hideToolActivity: true,
  tokenRate: true,
  showProgress: true,
  notifications: true,
  panel: 'auto',
  panelTab: 'overview',
};

const defaultConfigPath = fileURLToPath(new URL('../.dot-tui.json', import.meta.url));

function pickEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

function parseBool(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (value === '1' || value === 'true' || value === 'yes' || value === 'on') return true;
  if (value === '0' || value === 'false' || value === 'no' || value === 'off') return false;
  return undefined;
}

export function loadUiConfig(
  env: NodeJS.ProcessEnv = process.env,
  filePath: string = defaultConfigPath,
): UiConfig {
  const base: UiConfig = {...DEFAULT_UI_CONFIG};
  if (env.TERM === 'dumb') base.symbolPreset = 'ascii';

  try {
    const raw = JSON.parse(readFileSync(filePath, 'utf8'));
    if (raw && typeof raw === 'object') {
      const theme = pickEnum(raw.theme, THEMES);
      const symbolPreset = pickEnum(raw.symbolPreset, SYMBOL_PRESETS);
      const composerShape = pickEnum(raw.composerShape, COMPOSER_SHAPES);
      const panel = pickEnum(raw.panel, PANEL_VISIBILITIES);
      const panelTab = pickEnum(raw.panelTab, PANEL_TABS);
      if (theme) base.theme = theme;
      if (symbolPreset) base.symbolPreset = symbolPreset;
      if (composerShape) base.composerShape = composerShape;
      if (panel) base.panel = panel;
      if (panelTab) base.panelTab = panelTab;
      const transparent = parseBool(raw.statusLineTransparent);
      const colorBlind = parseBool(raw.colorBlindMode);
      const hideThinking = parseBool(raw.hideThinkingBlock);
      const hideTools = parseBool(raw.hideToolActivity);
      const tokenRate = parseBool(raw.tokenRate);
      const showProgress = parseBool(raw.showProgress);
      const notifications = parseBool(raw.notifications);
      if (transparent !== undefined) base.statusLineTransparent = transparent;
      if (colorBlind !== undefined) base.colorBlindMode = colorBlind;
      if (hideThinking !== undefined) base.hideThinkingBlock = hideThinking;
      if (hideTools !== undefined) base.hideToolActivity = hideTools;
      if (tokenRate !== undefined) base.tokenRate = tokenRate;
      if (showProgress !== undefined) base.showProgress = showProgress;
      if (notifications !== undefined) base.notifications = notifications;
    }
  } catch {
    // Missing or unreadable user config falls back to defaults.
  }

  const envTheme = pickEnum(env.DOT_TUI_THEME, THEMES);
  const envSymbols = pickEnum(env.DOT_TUI_SYMBOLS, SYMBOL_PRESETS);
  const envComposer = pickEnum(env.DOT_TUI_COMPOSER, COMPOSER_SHAPES);
  const envPanel = pickEnum(env.DOT_TUI_PANEL, PANEL_VISIBILITIES);
  const envColorBlind = parseBool(env.DOT_TUI_COLORBLIND);
  const envProgress = parseBool(env.DOT_TUI_PROGRESS);
  const envNotifications = parseBool(env.DOT_TUI_NOTIFY);
  if (envTheme) base.theme = envTheme;
  if (envSymbols) base.symbolPreset = envSymbols;
  if (envComposer) base.composerShape = envComposer;
  if (envPanel) base.panel = envPanel;
  if (envColorBlind !== undefined) base.colorBlindMode = envColorBlind;
  if (envProgress !== undefined) base.showProgress = envProgress;
  if (envNotifications !== undefined) base.notifications = envNotifications;
  return base;
}

export function saveUiConfig(config: UiConfig, filePath: string = defaultConfigPath): void {
  try {
    writeFileSync(filePath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  } catch {
    // Non-fatal if workspace is read-only.
  }
}

export function formatUiConfig(config: UiConfig): string {
  return [
    `theme: ${config.theme}  (/theme ${THEMES.join('|')})`,
    `composer: ${config.composerShape}  (/composer ${COMPOSER_SHAPES.join('|')})`,
    `symbols: ${config.symbolPreset}  (/symbols ${SYMBOL_PRESETS.join('|')})`,
    `panel: ${config.panel} · tab: ${config.panelTab}  (/panel · Ctrl+B · Tab)`,
    `statusLine.transparent: ${config.statusLineTransparent ? 'on' : 'off'}  (/statusline)`,
    `colorBlindMode: ${config.colorBlindMode ? 'on' : 'off'}  (/colorblind)`,
    `hideThinkingBlock: ${config.hideThinkingBlock ? 'on' : 'off'}  (/thinking · Ctrl+T)`,
    `hideToolActivity: ${config.hideToolActivity ? 'on' : 'off'}  (/tools · Ctrl+O)`,
    `composer.tokenRate: ${config.tokenRate ? 'on' : 'off'}  (/rate)`,
    `terminal.showProgress: ${config.showProgress ? 'on' : 'off'}`,
    `terminal.notifications: ${config.notifications ? 'on' : 'off'}  (/notify)`,
  ].join('\n');
}
