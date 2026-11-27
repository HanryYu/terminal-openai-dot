import React from 'react';
import {Box,Text} from 'ink';
import stringWidth from 'string-width';
import type {DotPanelData} from './cloud-panel.js';
import {wrapText} from './layout.js';
import {formatMarkdownLines,type SpanRole,type StyledLine} from './markdown.js';
import {
  SidePanel,
  buildPanelRows,
  hitTestSidePanel,
  resolvePanelLayout,
  type SidePanelHit,
} from './side-panel.js';
import {safeText,type Row} from './state.js';
import {resolveSymbols,type SymbolSet} from './symbols.js';
import {resolveTheme,type ThemePalette} from './theme.js';
import type {OverlayState} from './tui/overlays.js';
import {DEFAULT_UI_CONFIG,type ComposerShape,type UiConfig} from './ui-config.js';

const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

export function previousCursor(value: string, pos: number): number {
  let previous = 0;
  for (const part of segmenter.segment(value)) {
    if (part.index >= pos) break;
    previous = part.index;
  }
  return previous;
}

export function nextCursor(value: string, pos: number): number {
  for (const part of segmenter.segment(value)) if (part.index > pos) return part.index;
  return value.length;
}

function truncate(value: string, width: number): string {
  if (width <= 0) return '';
  let out = '';
  for (const {segment} of segmenter.segment(value)) {
    if (stringWidth(out + segment) > width) break;
    out += segment;
  }
  return out;
}

function truncateEllipsis(value: string, width: number): string {
  if (width <= 0) return '';
  if (stringWidth(value) <= width) return value;
  if (width === 1) return truncate(value, 1);
  return truncate(value, width - 1) + '…';
}

export type DisplayLine = {
  id: string;
  text: string;
  kind: string;
  label: boolean;
  spans?: StyledLine;
  rail?: 'you' | 'system' | 'error';
  indent?: boolean;
};

export type MessageLinesOptions = {
  hideThinkingBlock?: boolean;
  hideToolActivity?: boolean;
  symbols?: SymbolSet;
};

export function messageLines(
  rows: Row[],
  width: number,
  options: MessageLinesOptions = {},
): DisplayLine[] {
  const symbols = options.symbols ?? resolveSymbols(DEFAULT_UI_CONFIG.symbolPreset);
  const hideThinking = options.hideThinkingBlock ?? false;
  const hideTools = options.hideToolActivity ?? false;

  const visibleRows = rows.filter(r => {
    if (r.kind === 'summary' && hideThinking) return false;
    if (r.kind === 'tool' && hideTools && r.status !== 'failed') return false;
    return true;
  });

  const result: DisplayLine[] = [];
  visibleRows.forEach((r, index) => {
    const label =
      r.kind === 'you'
        ? 'You'
        : r.kind === 'assistant'
          ? 'Dot'
          : r.kind === 'plan'
            ? 'Plan'
            : r.kind === 'participant'
              ? 'Participant'
              : r.kind === 'error'
                ? 'Error'
                : r.kind === 'system'
                  ? 'System'
                  : r.kind === 'summary'
                    ? 'Thinking'
                    : r.kind === 'tool'
                      ? `Tool ${symbols.dot} ${r.status ?? ''}`.trim()
                      : r.kind;
    const rail: DisplayLine['rail'] =
      r.kind === 'you' ? 'you' : r.kind === 'system' ? 'system' : r.kind === 'error' ? 'error' : undefined;
    const indent = !rail;
    const contentWidth = Math.max(1, width - 2);
    const labelWidth = r.kind === 'error' ? Math.max(1, contentWidth - 2) : contentWidth;

    if (r.kind === 'assistant' || index === 0 || visibleRows[index - 1]?.kind !== r.kind) {
      result.push({
        id: `${r.id}/label`,
        text: truncate(label, labelWidth),
        kind: r.kind,
        label: true,
        rail,
      });
    }

    const cleaned = safeText(r.text);
    if (r.kind === 'assistant' || r.kind === 'plan' || r.kind === 'participant') {
      const styled = formatMarkdownLines(cleaned, contentWidth, symbols);
      styled.forEach((spans, n) => {
        result.push({
          id: `${r.id}/line/${n}`,
          text: spans.map(s => s.text).join(''),
          kind: r.kind,
          label: false,
          spans,
          indent,
        });
      });
    } else {
      wrapText(cleaned, contentWidth).forEach((text, n) => {
        result.push({
          id: `${r.id}/line/${n}`,
          text,
          kind: r.kind,
          label: false,
          rail,
          indent,
        });
      });
    }

    if (r.kind === 'assistant' || index === visibleRows.length - 1 || visibleRows[index + 1]?.kind !== r.kind) {
      result.push({id: `${r.id}/end`, text: '', kind: r.kind, label: false});
    }
  });

  return result;
}

type Cell = {text: string; cursor: boolean; index: number};

export function composerLines(input: string, cursor: number, width: number, secret: boolean): Cell[][] {
  const safeWidth = Math.max(1, width);
  const lines: Cell[][] = [[]];
  let used = 0;
  let found = false;
  const append = (text: string, isCursor: boolean, index: number) => {
    const w = stringWidth(text);
    if (used + w > safeWidth && used > 0) {
      lines.push([]);
      used = 0;
    }
    lines.at(-1)!.push({text, cursor: isCursor, index});
    used += w;
  };
  for (const part of segmenter.segment(input)) {
    const isCursor = part.index === cursor;
    if (isCursor) found = true;
    if (part.segment === '\n') {
      if (isCursor) append(' ', true, part.index);
      lines.push([]);
      used = 0;
    } else {
      append(secret ? '*' : part.segment, isCursor, part.index);
    }
  }
  if (!found) append(' ', true, input.length);
  return lines;
}

export function composerViewport(input: string, cursor: number, width: number, secret: boolean): Cell[][] {
  const all = composerLines(input, cursor, width, secret);
  const row = all.findIndex(line => line.some(cell => cell.cursor));
  const start = Math.max(0, Math.min(row, all.length - 4));
  return all.slice(start, start + 4);
}

export function composerCursorAt(
  input: string,
  cursor: number,
  width: number,
  secret: boolean,
  rowInViewport: number,
  colInText: number,
): number {
  if (!input) return 0;
  const viewport = composerViewport(input, cursor, width, secret);
  const line = viewport[Math.max(0, Math.min(rowInViewport, viewport.length - 1))];
  if (!line || !line.length) return input.length;
  let used = 0;
  for (const cell of line) {
    const w = Math.max(1, stringWidth(cell.text));
    if (colInText < used + w) return cell.index;
    used += w;
  }
  const last = line.at(-1)!;
  return Math.min(input.length, last.index + (last.index < input.length ? nextCursor(input, last.index) - last.index : 0));
}

export function chromeRowCount(shape: ComposerShape = DEFAULT_UI_CONFIG.composerShape): number {
  switch (shape) {
    case 'claude':
    case 'box':
      return 3;
    case 'rule':
      return 2;
    case 'band':
    case 'borderless':
      return 1;
  }
}

export function composerTextWidth(inner: number, shape: ComposerShape = DEFAULT_UI_CONFIG.composerShape): number {
  switch (shape) {
    case 'box':
      return Math.max(1, inner - 6);
    case 'band':
      return Math.max(1, inner - 3);
    case 'claude':
    case 'rule':
    case 'borderless':
      return Math.max(1, inner - 2);
  }
}

export function approvalPresentation(request: any): {title: string; detail: string} {
  const p = request?.params ?? {};
  switch (request?.method) {
    case 'item/commandExecution/requestApproval':
      return {
        title: 'Run command?',
        detail: [p.command, p.cwd && `Directory: ${p.cwd}`].filter(Boolean).map(safeText).join('\n'),
      };
    case 'item/fileChange/requestApproval':
      return {title: 'Apply changes?', detail: safeText(p.reason ?? '')};
    case 'item/permissions/requestApproval':
      return {title: 'Permission required', detail: safeText(p.reason ?? '')};
    case 'item/tool/requestUserInput':
      return {
        title: 'Answer required',
        detail: safeText(p.questions?.map((q: any) => q.question ?? q.header ?? '').filter(Boolean).join('\n') ?? ''),
      };
    case 'mcpServer/elicitation/request':
      return {title: 'Answer required', detail: safeText(p.message ?? '')};
    default:
      return {title: 'Action requires review', detail: ''};
  }
}

type StatusTone = 'ready' | 'working' | 'warning' | 'error';

function classifyStatus(status: string, hasRequest: boolean): StatusTone {
  if (hasRequest) return 'warning';
  if (/Error|Failed|Disconnected|unavailable|unconfirmed/i.test(status)) return 'error';
  if (/Sign in|paused|view only|Interrupted/i.test(status)) return 'warning';
  if (/Working|Sending|Connecting/i.test(status)) return 'working';
  return 'ready';
}

function toneColor(tone: StatusTone, palette: ThemePalette): string | undefined {
  switch (tone) {
    case 'error':
      return palette.error;
    case 'warning':
      return palette.warning;
    case 'working':
      return palette.accent;
    case 'ready':
      return palette.success;
  }
}

function toneBorderColor(tone: StatusTone, palette: ThemePalette): string | undefined {
  switch (tone) {
    case 'error':
      return palette.error;
    case 'warning':
      return palette.warning;
    case 'working':
      return palette.borderAccent;
    case 'ready':
      return palette.border;
  }
}

function toneGlyph(tone: StatusTone, symbols: SymbolSet, spinnerFrame: number): string {
  switch (tone) {
    case 'error':
      return symbols.err;
    case 'warning':
      return symbols.warn;
    case 'working':
      return symbols.busy[spinnerFrame % symbols.busy.length]!;
    case 'ready':
      return symbols.ok;
  }
}

function spanStyle(
  role: SpanRole,
  palette: ThemePalette,
): {color?: string; bold?: boolean; dimColor?: boolean; italic?: boolean; underline?: boolean; strikethrough?: boolean} {
  switch (role) {
    case 'heading':
    case 'tableHeader':
      return {color: palette.mdHeading, bold: true};
    case 'headingSub':
      return {color: palette.mdHeadingSub ?? palette.gold, bold: true};
    case 'bold':
      return {bold: true};
    case 'italic':
      return {italic: true};
    case 'boldItalic':
      return {bold: true, italic: true};
    case 'strike':
      return {color: palette.dim, strikethrough: true, dimColor: palette.noColor};
    case 'code':
      return {color: palette.mdCode};
    case 'link':
      return {color: palette.mdLink ?? palette.accent, underline: true};
    case 'bullet':
      return {color: palette.mdListBullet, bold: true};
    case 'checkDone':
      return {color: palette.success, bold: true};
    case 'checkTodo':
      return {color: palette.dim, dimColor: palette.noColor};
    case 'quote':
      return {color: palette.mdQuote, italic: true};
    case 'codeBlock':
      return {color: palette.mdCodeBlock};
    case 'codeKeyword':
      return {color: palette.syntaxKeyword, bold: true};
    case 'codeString':
      return {color: palette.syntaxString};
    case 'codeNumber':
      return {color: palette.syntaxNumber};
    case 'codeComment':
      return {color: palette.syntaxComment, italic: true, dimColor: palette.noColor};
    case 'hr':
      return {color: palette.border, dimColor: palette.noColor};
    case 'muted':
      return {color: palette.muted, dimColor: palette.noColor};
    case 'plain':
      return {};
  }
}

function renderMessageLine(line: DisplayLine, palette: ThemePalette, symbols: SymbolSet) {
  const railGlyph = `${symbols.userRail} `;
  const railColor =
    line.rail === 'you'
      ? palette.userRail
      : line.rail === 'system'
        ? palette.systemRail
        : line.rail === 'error'
          ? palette.error
          : undefined;

  if (line.label) {
    const labelColor =
      line.kind === 'error'
        ? palette.error
        : line.kind === 'you'
          ? palette.userLabel
          : line.kind === 'system'
            ? palette.systemLabel
            : line.kind === 'assistant' || line.kind === 'plan'
              ? palette.assistantLabel
              : palette.muted;
    const badge =
      line.kind === 'assistant'
        ? {text: `${symbols.brand} `, color: palette.assistantBadge ?? palette.accent}
        : line.kind === 'plan'
          ? {text: `${symbols.bullet} `, color: palette.accent}
          : line.kind === 'participant'
            ? {text: '○ ', color: palette.muted}
            : line.kind === 'summary' || line.kind === 'tool'
              ? {text: `${symbols.dot} `, color: palette.dim}
              : undefined;
    const dimLabel = (line.kind === 'summary' || line.kind === 'tool') && palette.noColor;
    return (
      <Text key={line.id}>
        {line.rail && (
          <Text color={railColor} dimColor={palette.noColor}>
            {railGlyph}
          </Text>
        )}
        {badge && (
          <Text color={badge.color} dimColor={palette.noColor}>
            {badge.text}
          </Text>
        )}
        <Text bold color={labelColor} dimColor={dimLabel}>
          {line.kind === 'error' ? `${symbols.err} ${line.text || 'Error'}` : line.text || ' '}
        </Text>
      </Text>
    );
  }

  if (line.spans) {
    if (!line.text) return <Text key={line.id}> </Text>;
    return (
      <Text key={line.id}>
        {line.indent ? '  ' : null}
        {line.spans.map((span, idx) => {
          const s = spanStyle(span.role, palette);
          return (
            <Text
              key={idx}
              color={s.color}
              bold={s.bold}
              dimColor={s.dimColor}
              italic={s.italic}
              underline={s.underline}
              strikethrough={s.strikethrough}
            >
              {span.text}
            </Text>
          );
        })}
      </Text>
    );
  }

  const textColor =
    line.kind === 'error'
      ? palette.error
      : line.kind === 'system'
        ? palette.systemText
        : line.kind === 'summary' || line.kind === 'tool'
          ? palette.muted
          : palette.text;
  const dimBody = (line.kind === 'summary' || line.kind === 'tool' || line.kind === 'system') && palette.noColor;

  return (
    <Text key={line.id}>
      {line.rail && (
        <Text color={railColor} dimColor={line.rail === 'you' ? true : palette.noColor}>
          {railGlyph}
        </Text>
      )}
      {line.indent && line.text ? '  ' : null}
      <Text color={textColor} dimColor={dimBody}>
        {line.text || (line.rail ? '' : ' ')}
      </Text>
    </Text>
  );
}

type StatusSegment = {text: string; color?: string; bold?: boolean; dimColor?: boolean; priority: number};

function fitSegments(segments: StatusSegment[], sep: string, maxWidth: number): StatusSegment[] {
  const sepWidth = stringWidth(sep);
  const chosen: StatusSegment[] = [];
  let used = 0;
  for (const seg of segments) {
    const add = (chosen.length ? sepWidth : 0) + stringWidth(seg.text);
    if (used + add <= maxWidth) {
      chosen.push(seg);
      used += add;
    } else if (seg.priority === 0 && chosen.length === 0) {
      chosen.push({...seg, text: truncateEllipsis(seg.text, maxWidth)});
      break;
    }
  }
  return chosen;
}

function parseTitleParts(title: string): {brand: string; mode?: string} {
  const cleaned = title.replace(/^[●*]\s*/, '').trim();
  const parts = cleaned.split(/\s*·\s*/).filter(Boolean);
  return {brand: parts[0] ?? 'Dot', mode: parts.slice(1).join(' · ') || undefined};
}

export type ChatScreenProps = {
  columns: number;
  rows: number;
  lines: DisplayLine[];
  offset: number;
  rowBudget: number;
  input: string;
  inputCursor: number;
  secret: boolean;
  busy: boolean;
  placeholder: string;
  status: string;
  title: string;
  request?: any;
  pendingCount: number;
  uiConfig?: UiConfig;
  spinnerFrame?: number;
  tokenRate?: number;
  messageCount?: number;
  hasOlderHistory?: boolean;
  loadingOlder?: boolean;
  hiddenThinkingCount?: number;
  hiddenToolCount?: number;
  panelData?: DotPanelData;
  panelScroll?: number;
  panelSelectedId?: string;
  panelFocused?: boolean;
  panelProgress?: number;
  helpOpen?: boolean;
  helpScroll?: number;
  overlay?: OverlayState | null;
  toast?: string;
};

export type ChatHitResult =
  | {zone: 'panel'; hit: SidePanelHit}
  | {zone: 'chip'}
  | {zone: 'approval'; action: 'details' | 'allow' | 'deny'}
  | {zone: 'composer'; cursorIndex: number}
  | {zone: 'status'; action: 'help' | 'panel' | 'latest'}
  | {zone: 'chat'};

export function hitTestChatScreen(
  col: number,
  row: number,
  ctx: {
    columns: number;
    rows: number;
    rowBudget: number;
    input: string;
    inputCursor: number;
    secret: boolean;
    offset: number;
    hasRequest: boolean;
    uiConfig?: UiConfig;
    panelData?: DotPanelData;
    panelScroll?: number;
    panelSelectedId?: string;
  },
): ChatHitResult {
  const config = ctx.uiConfig ?? DEFAULT_UI_CONFIG;
  const palette = resolveTheme(config.theme, config.colorBlindMode);
  const symbols = resolveSymbols(config.symbolPreset);
  const shape = config.composerShape;
  const panelLayout = resolvePanelLayout(ctx.columns, config.panel, !!ctx.panelData);
  const chatBoxWidth = Math.min(panelLayout.chatColumns, 102);
  const inner = Math.max(1, Math.min(panelLayout.chatColumns - 2, 100));
  const textWidth = composerTextWidth(inner, shape);
  const inputHeight = ctx.input ? composerViewport(ctx.input, ctx.inputCursor, textWidth, ctx.secret).length : 1;
  const fixedChrome = chromeRowCount(shape);
  const approvalHeight = ctx.hasRequest ? 4 : 0;
  const maxRowBudget = Math.max(1, ctx.rows - 1 - fixedChrome - inputHeight - approvalHeight);
  const effectiveBudget = Math.min(ctx.rowBudget, maxRowBudget);
  const totalHeight = effectiveBudget + approvalHeight + fixedChrome + inputHeight;

  if (panelLayout.mode === 'drawer' && ctx.panelData) {
    const panelRows = buildPanelRows(config.panelTab, ctx.panelData, palette, symbols);
    const hit = hitTestSidePanel(col - 1, row - 1, {
      width: panelLayout.panelWidth,
      height: Math.max(8, ctx.rows - 1),
      mode: 'drawer',
      tab: config.panelTab,
      rows: panelRows,
      scrollOffset: ctx.panelScroll ?? 0,
      selectedId: ctx.panelSelectedId,
    });
    return {zone: 'panel', hit};
  }

  if (panelLayout.mode === 'split' && ctx.panelData && col > chatBoxWidth) {
    const panelRows = buildPanelRows(config.panelTab, ctx.panelData, palette, symbols);
    const hit = hitTestSidePanel(col - chatBoxWidth - 1, row - 1, {
      width: panelLayout.panelWidth,
      height: totalHeight,
      mode: 'split',
      tab: config.panelTab,
      rows: panelRows,
      scrollOffset: ctx.panelScroll ?? 0,
      selectedId: ctx.panelSelectedId,
    });
    return {zone: 'panel', hit};
  }

  // Chat column is 1-based padded by 1 cell on left: content col = col - 2
  const contentCol = col - 2;

  if (ctx.hasRequest && row === effectiveBudget + 4) {
    const actionLine = '/details · /allow · /deny · /answer <JSON>';
    const detailsEnd = 2 + stringWidth('/details');
    const allowStart = 2 + stringWidth('/details · ');
    const allowEnd = allowStart + stringWidth('/allow');
    const denyStart = 2 + stringWidth('/details · /allow · ');
    const denyEnd = denyStart + stringWidth('/deny');
    if (contentCol >= 2 && contentCol < detailsEnd) return {zone: 'approval', action: 'details'};
    if (contentCol >= allowStart && contentCol < allowEnd) return {zone: 'approval', action: 'allow'};
    if (contentCol >= denyStart && contentCol < denyEnd && actionLine) return {zone: 'approval', action: 'deny'};
  }

  const composerStart = effectiveBudget + approvalHeight + 1;
  const hasTopRow = shape === 'claude' || shape === 'rule' || shape === 'box' || shape === 'band';
  const inputStartRow = composerStart + (hasTopRow ? 1 : 0);
  const inputEndRow = inputStartRow + inputHeight - 1;

  if ((shape === 'claude' || shape === 'rule' || shape === 'box') && row === composerStart) {
    if (ctx.offset > 0 && contentCol >= Math.floor(inner * 0.45)) return {zone: 'chip'};
  }

  if (row >= inputStartRow && row <= inputEndRow) {
    const gutterWidth = shape === 'box' ? 4 : shape === 'band' ? 3 : 2;
    const cursorIndex = composerCursorAt(
      ctx.input,
      ctx.inputCursor,
      textWidth,
      ctx.secret,
      row - inputStartRow,
      Math.max(0, contentCol - gutterWidth),
    );
    return {zone: 'composer', cursorIndex};
  }

  const statusRow = shape === 'band' ? composerStart : totalHeight;
  if (row === statusRow) {
    if (ctx.offset > 0) {
      const latestText = `${symbols.up} History ${symbols.dot} End latest`;
      if (contentCol >= inner - stringWidth(latestText)) return {zone: 'status', action: 'latest'};
    } else {
      const helpW = stringWidth('/help');
      if (contentCol >= inner - helpW) return {zone: 'status', action: 'help'};
      if (ctx.panelData && inner >= 32) {
        const panelLabel = `Panel ${symbols.dot} `;
        const panelStart = inner - helpW - stringWidth(panelLabel);
        if (contentCol >= panelStart && contentCol < inner - helpW) return {zone: 'status', action: 'panel'};
      }
    }
  }

  return {zone: 'chat'};
}

export function ChatScreen(p: ChatScreenProps) {
  const config = p.uiConfig ?? DEFAULT_UI_CONFIG;
  const palette = resolveTheme(config.theme, config.colorBlindMode);
  const symbols = resolveSymbols(config.symbolPreset);
  const shape = config.composerShape;

  const panelLayout = resolvePanelLayout(p.columns, config.panel, !!p.panelData);
  const chatColumns = panelLayout.chatColumns;
  const inner = Math.max(1, Math.min(chatColumns - 2, 100));
  const textWidth = composerTextWidth(inner, shape);
  const inputLines = p.input ? composerViewport(p.input, p.inputCursor, textWidth, p.secret) : [];
  const inputHeight = p.input ? inputLines.length : 1;
  const fixedChrome = chromeRowCount(shape);
  const approvalHeight = p.request ? 4 : 0;
  const needed = 1 + fixedChrome + inputHeight + approvalHeight;

  if (p.columns < 20 || p.rows < Math.max(8, needed)) {
    return <Text>Terminal too small (min 20×{Math.max(8, needed)})</Text>;
  }

  if (panelLayout.mode === 'drawer' && p.panelData) {
    return (
      <SidePanel
        width={panelLayout.panelWidth}
        height={Math.max(8, p.rows - 1)}
        mode="drawer"
        tab={config.panelTab}
        data={p.panelData}
        palette={palette}
        symbols={symbols}
        scrollOffset={p.panelScroll}
        selectedId={p.panelSelectedId}
        focused={true}
      />
    );
  }

  const maxRowBudget = Math.max(1, p.rows - 1 - fixedChrome - inputHeight - approvalHeight);
  const effectiveBudget = Math.min(p.rowBudget, maxRowBudget);
  const totalHeight = effectiveBudget + approvalHeight + fixedChrome + inputHeight;
  const end = Math.max(0, p.lines.length - p.offset);
  const visible = p.lines.slice(Math.max(0, end - effectiveBudget), end);

  const tone = classifyStatus(p.status, !!p.request);
  const chipColor = toneColor(tone, palette);
  const ruleColor = toneBorderColor(tone, palette);
  const glyph = toneGlyph(tone, symbols, p.spinnerFrame ?? 0);

  const chipText = p.offset > 0
    ? `${symbols.up} ${p.offset} lines ${symbols.dot} End`
    : p.request
      ? `${glyph} Approval${p.pendingCount > 1 ? ` (${p.pendingCount})` : ''}`
      : p.loadingOlder
        ? `${symbols.busy[(p.spinnerFrame ?? 0) % symbols.busy.length]} Loading history`
        : `${glyph} ${p.status}${config.tokenRate && p.tokenRate && p.tokenRate > 0 ? ` ${symbols.dot} ${Math.round(p.tokenRate)}t/s` : ''}`;

  const approval = p.request ? approvalPresentation(p.request) : undefined;
  const {brand, mode} = parseTitleParts(p.title);

  const renderTopRuleChip = () => {
    const safeChip = truncateEllipsis(chipText, Math.max(0, inner - 4));
    const chipLabel = safeChip ? ` ${safeChip} ` : '';
    const chipW = stringWidth(chipLabel);
    const leftLen = Math.max(1, inner - chipW - 1);
    const rightLen = Math.max(0, inner - leftLen - chipW);
    return (
      <Text>
        <Text color={ruleColor} dimColor={palette.noColor}>
          {symbols.rule.repeat(leftLen)}
        </Text>
        {chipLabel && (
          <Text color={p.offset > 0 ? palette.accent : chipColor} bold={tone !== 'ready' || p.offset > 0} dimColor={tone === 'ready' && p.offset === 0 && palette.noColor}>
            {chipLabel}
          </Text>
        )}
        <Text color={ruleColor} dimColor={palette.noColor}>
          {symbols.rule.repeat(rightLen)}
        </Text>
      </Text>
    );
  };

  const renderBottomRule = () => (
    <Text color={palette.border} dimColor={palette.noColor}>
      {symbols.rule.repeat(inner)}
    </Text>
  );

  const renderBoxTop = () => {
    const safeChip = truncateEllipsis(chipText, Math.max(0, inner - 6));
    const chipLabel = safeChip ? ` ${safeChip} ` : '';
    const chipW = stringWidth(chipLabel);
    const leftPad = 2;
    const rightFill = Math.max(0, inner - 2 - leftPad - chipW);
    return (
      <Text>
        <Text color={ruleColor} dimColor={palette.noColor}>
          {symbols.box.tl + symbols.box.h.repeat(leftPad)}
        </Text>
        {chipLabel && (
          <Text color={p.offset > 0 ? palette.accent : chipColor} bold={tone !== 'ready'}>
            {chipLabel}
          </Text>
        )}
        <Text color={ruleColor} dimColor={palette.noColor}>
          {symbols.box.h.repeat(rightFill) + symbols.box.tr}
        </Text>
      </Text>
    );
  };

  const renderBoxBottom = () => (
    <Text color={palette.border} dimColor={palette.noColor}>
      {symbols.box.bl + symbols.box.h.repeat(Math.max(0, inner - 2)) + symbols.box.br}
    </Text>
  );

  const renderStatusLine = (includeChip: boolean) => {
    const sep = ` ${symbols.sepLeft} `;
    const showPanelBtn = !!p.panelData && inner >= 32 && p.offset === 0;
    const rightHint =
      p.offset > 0
        ? `${symbols.up} History ${symbols.dot} End latest`
        : showPanelBtn
          ? `Panel ${symbols.dot} /help`
          : '/help';
    const rightText = truncate(rightHint, Math.max(0, Math.floor(inner / 2)));
    const rightWidth = stringWidth(rightText);

    const rawLeft: StatusSegment[] = [
      {text: `${symbols.brand} ${brand}`, color: palette.statusModel, bold: true, priority: 0},
    ];
    if (mode) {
      rawLeft.push({text: mode, color: palette.statusMeta, dimColor: palette.noColor, priority: 1});
    }
    if (includeChip) {
      rawLeft.push({text: chipText, color: chipColor, bold: tone !== 'ready', priority: 1});
    }
    if (p.messageCount && p.messageCount > 0) {
      const historyPart = p.hasOlderHistory
        ? `${p.messageCount} msgs ${symbols.dot} older ${symbols.up}`
        : `${p.messageCount} msgs`;
      rawLeft.push({text: historyPart, color: palette.dim, dimColor: palette.noColor, priority: 2});
    }
    const hiddenParts: string[] = [];
    if (p.hiddenThinkingCount && p.hiddenThinkingCount > 0) hiddenParts.push(`${p.hiddenThinkingCount} thinking`);
    if (p.hiddenToolCount && p.hiddenToolCount > 0) hiddenParts.push(`${p.hiddenToolCount} tools`);
    if (hiddenParts.length) {
      rawLeft.push({text: `${hiddenParts.join(', ')} hidden`, color: palette.dim, dimColor: palette.noColor, priority: 3});
    }

    const leftBudget = Math.max(0, inner - rightWidth - (rightWidth > 0 ? 2 : 0));
    const fittedLeft = fitSegments(rawLeft, sep, leftBudget);
    const leftWidth = fittedLeft.reduce(
      (acc, seg, idx) => acc + stringWidth(seg.text) + (idx > 0 ? stringWidth(sep) : 0),
      0,
    );
    const gap = Math.max(1, inner - leftWidth - rightWidth);
    const bg = !config.statusLineTransparent && !palette.noColor ? palette.statusBg : undefined;

    return (
      <Text backgroundColor={bg}>
        {fittedLeft.map((seg, idx) => (
          <React.Fragment key={idx}>
            {idx > 0 && (
              <Text color={palette.statusSep} dimColor={palette.noColor}>
                {sep}
              </Text>
            )}
            <Text color={seg.color} bold={seg.bold} dimColor={seg.dimColor}>
              {seg.text}
            </Text>
          </React.Fragment>
        ))}
        {' '.repeat(Math.max(0, inner - leftWidth - rightWidth >= 1 ? gap : 0))}
        {rightWidth > 0 && leftWidth + rightWidth + 1 <= inner && (
          <Text color={p.offset > 0 ? palette.accent : palette.dim} dimColor={palette.noColor}>
            {rightText}
          </Text>
        )}
      </Text>
    );
  };

  const renderInputRow = (cells: Cell[] | null, rowIndex: number) => {
    const promptGlyph = shape === 'band' ? `${symbols.bandPrompt} ` : `${symbols.prompt} `;
    const contGlyph = ' '.repeat(stringWidth(promptGlyph));
    const gutter = rowIndex === 0 ? promptGlyph : contGlyph;

    const content = cells ? (
      <>
        {cells.map((cell, j) => (
          <Text key={j} inverse={cell.cursor && !p.panelFocused}>
            {cell.text}
          </Text>
        ))}
      </>
    ) : (
      <>
        <Text inverse={!p.panelFocused}> </Text>
        <Text color={palette.dim} dimColor={palette.noColor}>
          {truncate(p.placeholder, Math.max(0, textWidth - 1))}
        </Text>
      </>
    );

    if (shape === 'box') {
      const usedWidth = cells
        ? cells.reduce((sum, c) => sum + stringWidth(c.text), 0)
        : 1 + stringWidth(truncate(p.placeholder, Math.max(0, textWidth - 1)));
      const pad = ' '.repeat(Math.max(0, textWidth - usedWidth));
      return (
        <Text key={rowIndex}>
          <Text color={palette.border} dimColor={palette.noColor}>
            {symbols.box.v}{' '}
          </Text>
          <Text color={palette.accent} bold={rowIndex === 0}>
            {gutter}
          </Text>
          {content}
          {pad}
          <Text color={palette.border} dimColor={palette.noColor}>
            {' '}
            {symbols.box.v}
          </Text>
        </Text>
      );
    }

    return (
      <Text key={rowIndex}>
        <Text color={palette.accent} bold={rowIndex === 0}>
          {gutter}
        </Text>
        {content}
      </Text>
    );
  };

  const renderComposerRows = () =>
    p.input ? inputLines.map((line, i) => renderInputRow(line, i)) : renderInputRow(null, 0);

  const chatColumn = (
    <Box flexDirection="column" paddingX={1} width={Math.min(chatColumns, 102)}>
      <Box flexDirection="column" justifyContent="flex-end" height={effectiveBudget}>
        {visible.map(line => renderMessageLine(line, palette, symbols))}
      </Box>

      {p.request && (
        <Box flexDirection="column" height={4}>
          <Text>
            <Text color={palette.warning} dimColor={palette.noColor}>
              {symbols.userRail}{' '}
            </Text>
            <Text bold color={palette.warning}>
              {truncate(
                `${symbols.warn} ${approval!.title}${p.pendingCount > 1 ? ` (${p.pendingCount})` : ''}`,
                Math.max(1, inner - 2),
              )}
            </Text>
          </Text>
          {approval!.detail &&
            wrapText(approval!.detail, Math.max(1, inner - 2))
              .slice(0, 2)
              .map((line, i) => (
                <Text key={i}>
                  <Text color={palette.warning} dimColor={palette.noColor}>
                    {symbols.userRail}{' '}
                  </Text>
                  <Text>{line || ' '}</Text>
                </Text>
              ))}
          <Text>
            <Text color={palette.warning} dimColor={palette.noColor}>
              {symbols.userRail}{' '}
            </Text>
            <Text color={palette.muted} dimColor={palette.noColor}>
              {truncate('/details · /allow · /deny · /answer <JSON>', Math.max(1, inner - 2))}
            </Text>
          </Text>
        </Box>
      )}

      {shape === 'claude' && (
        <>
          {renderTopRuleChip()}
          {renderComposerRows()}
          {renderBottomRule()}
          {renderStatusLine(false)}
        </>
      )}

      {shape === 'rule' && (
        <>
          {renderTopRuleChip()}
          {renderComposerRows()}
          {renderStatusLine(false)}
        </>
      )}

      {shape === 'box' && (
        <>
          {renderBoxTop()}
          {renderComposerRows()}
          {renderBoxBottom()}
          {renderStatusLine(false)}
        </>
      )}

      {shape === 'band' && (
        <>
          {renderStatusLine(true)}
          {renderComposerRows()}
        </>
      )}

      {shape === 'borderless' && (
        <>
          {renderComposerRows()}
          {renderStatusLine(true)}
        </>
      )}
    </Box>
  );

  if (panelLayout.mode === 'split' && p.panelData) {
    return (
      <Box flexDirection="row" width={Math.min(chatColumns, 102) + panelLayout.panelWidth}>
        {chatColumn}
        <SidePanel
          width={panelLayout.panelWidth}
          height={totalHeight}
          mode="split"
          tab={config.panelTab}
          data={p.panelData}
          palette={palette}
          symbols={symbols}
          scrollOffset={p.panelScroll}
          selectedId={p.panelSelectedId}
          focused={p.panelFocused}
        />
      </Box>
    );
  }

  return chatColumn;
}
