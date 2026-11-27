import type {ThemeName} from './ui-config.js';

export type ThemePalette = {
  noColor: boolean;
  accent?: string;
  deepAccent?: string;
  gold?: string;
  text?: string;
  muted?: string;
  dim?: string;
  border?: string;
  borderAccent?: string;
  borderMuted?: string;
  userRail?: string;
  userLabel?: string;
  assistantBadge?: string;
  assistantLabel?: string;
  systemRail?: string;
  systemLabel?: string;
  systemText?: string;
  success?: string;
  warning?: string;
  error?: string;
  mdHeading?: string;
  mdHeadingSub?: string;
  mdLink?: string;
  mdCode?: string;
  mdCodeBlock?: string;
  mdCodeBlockBorder?: string;
  mdQuote?: string;
  mdListBullet?: string;
  syntaxKeyword?: string;
  syntaxString?: string;
  syntaxNumber?: string;
  syntaxComment?: string;
  statusModel?: string;
  statusMeta?: string;
  statusSep?: string;
  statusBg?: string;
};

export function isNoColor(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NO_COLOR !== undefined;
}

export function resolveTheme(
  name: ThemeName,
  colorBlindMode: boolean,
  noColor: boolean = isNoColor(),
): ThemePalette {
  if (noColor) return {noColor: true};

  if (name === 'light') {
    const accent = '#005f87';
    const success = colorBlindMode ? '#0451a5' : '#107c10';
    return {
      noColor: false,
      accent,
      deepAccent: '#0598bc',
      gold: '#af5f00',
      text: undefined,
      muted: '#555555',
      dim: '#767676',
      border: '#a5a5a5',
      borderAccent: accent,
      borderMuted: '#c8c8c8',
      userRail: accent,
      userLabel: accent,
      assistantBadge: accent,
      assistantLabel: '#af5f00',
      systemRail: '#808080',
      systemLabel: '#555555',
      systemText: '#767676',
      success,
      warning: '#af5f00',
      error: '#cd3131',
      mdHeading: accent,
      mdHeadingSub: '#af5f00',
      mdLink: '#0451a5',
      mdCode: colorBlindMode ? '#875f87' : '#005f5f',
      mdCodeBlock: '#555555',
      mdCodeBlockBorder: '#a5a5a5',
      mdQuote: '#555555',
      mdListBullet: accent,
      syntaxKeyword: accent,
      syntaxString: '#af5f00',
      syntaxNumber: '#875f87',
      syntaxComment: '#767676',
      statusModel: accent,
      statusMeta: '#555555',
      statusSep: '#808080',
      statusBg: '#e0e0e0',
    };
  }

  const electricBlue = '#00b4ff';
  const deepBlue = '#0082b3';
  const titaniumGold = '#d4c090';
  const brightAluminum = '#e8ecf4';
  const dimAluminum = '#9ca3b0';
  const subtleGray = '#3b424d';
  const borderMuted = '#2a3038';
  const warningAmber = '#ffb347';
  const alertRed = '#ff4757';
  const readoutGreen = '#00ff88';
  const darkTitanium = '#0f1216';

  return {
    noColor: false,
    accent: electricBlue,
    deepAccent: deepBlue,
    gold: titaniumGold,
    text: undefined,
    muted: dimAluminum,
    dim: '#6b7280',
    border: subtleGray,
    borderAccent: electricBlue,
    borderMuted,
    userRail: electricBlue,
    userLabel: electricBlue,
    assistantBadge: electricBlue,
    assistantLabel: titaniumGold,
    systemRail: '#6b7280',
    systemLabel: dimAluminum,
    systemText: '#6b7280',
    success: colorBlindMode ? electricBlue : readoutGreen,
    warning: warningAmber,
    error: alertRed,
    mdHeading: electricBlue,
    mdHeadingSub: titaniumGold,
    mdLink: electricBlue,
    mdCode: colorBlindMode ? titaniumGold : readoutGreen,
    mdCodeBlock: dimAluminum,
    mdCodeBlockBorder: subtleGray,
    mdQuote: dimAluminum,
    mdListBullet: electricBlue,
    syntaxKeyword: electricBlue,
    syntaxString: titaniumGold,
    syntaxNumber: warningAmber,
    syntaxComment: '#6b7280',
    statusModel: electricBlue,
    statusMeta: dimAluminum,
    statusSep: '#6b7280',
    statusBg: darkTitanium,
  };
}
