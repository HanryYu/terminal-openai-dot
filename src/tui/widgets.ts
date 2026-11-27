import stringWidth from 'string-width';
import {
  approvalPresentation,
  chromeRowCount,
  composerTextWidth,
  composerViewport,
  type ChatScreenProps,
  type DisplayLine,
} from '../chat-screen.js';
import {formatRelativeTime,type DotPanelData} from '../cloud-panel.js';
import {wrapText} from '../layout.js';
import type {StyledSpan} from '../markdown.js';
import {
  buildPanelRows,
  computeTabRanges,
  maxPanelScroll,
  panelListHeight,
  resolvePanelLayout,
} from '../side-panel.js';
import {resolveSymbols,type SymbolSet} from '../symbols.js';
import {resolveTheme,type ThemePalette} from '../theme.js';
import {DEFAULT_UI_CONFIG,type PanelTab} from '../ui-config.js';
import {sliceAnsiWidth} from './animation.js';
import {padRight,style,truncateEllipsis,truncatePlain,visibleWidth} from './ansi.js';
import {composeOverlay,type OverlayState} from './overlays.js';
import type {CursorPosition,RenderedFrame} from './renderer.js';

type StatusTone = 'ready' | 'working' | 'warning' | 'error';

function classifyStatus(status: string, hasRequest: boolean): StatusTone {
  if (hasRequest) return 'warning';
  if (/Error|Failed|Disconnected|unavailable|unconfirmed/i.test(status)) return 'error';
  if (/Sign in|paused|view only|Interrupted/i.test(status)) return 'warning';
  if (/Working|Sending|Connecting|Reconnecting/i.test(status)) return 'working';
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

function styleSpan(span: StyledSpan, palette: ThemePalette): string {
  const {text, role, href} = span;
  const safeHref = palette.noColor ? undefined : href;
  switch (role) {
    case 'heading':
      return style(text, {fg: palette.mdHeading, bold: true, href: safeHref});
    case 'headingSub':
      return style(text, {fg: palette.mdHeadingSub ?? palette.gold, bold: true, href: safeHref});
    case 'tableHeader':
      return style(text, {fg: palette.mdHeading, bold: true, href: safeHref});
    case 'bold':
      return style(text, {bold: true, href: safeHref});
    case 'italic':
      return style(text, {italic: true, href: safeHref});
    case 'boldItalic':
      return style(text, {bold: true, italic: true, href: safeHref});
    case 'strike':
      return style(text, {fg: palette.dim, strikethrough: true, dim: palette.noColor});
    case 'code':
      return style(text, {fg: palette.mdCode});
    case 'link':
      return style(text, {fg: palette.mdLink ?? palette.accent, underline: true, href: safeHref});
    case 'bullet':
      return style(text, {fg: palette.mdListBullet, bold: true});
    case 'checkDone':
      return style(text, {fg: palette.success, bold: true});
    case 'checkTodo':
      return style(text, {fg: palette.dim, dim: palette.noColor});
    case 'quote':
      return style(text, {fg: palette.mdQuote, italic: true, href: safeHref});
    case 'codeBlock':
      return style(text, {fg: palette.mdCodeBlock});
    case 'codeKeyword':
      return style(text, {fg: palette.syntaxKeyword, bold: true});
    case 'codeString':
      return style(text, {fg: palette.syntaxString});
    case 'codeNumber':
      return style(text, {fg: palette.syntaxNumber});
    case 'codeComment':
      return style(text, {fg: palette.syntaxComment, italic: true, dim: palette.noColor});
    case 'hr':
      return style(text, {fg: palette.border, dim: palette.noColor});
    case 'muted':
      return style(text, {fg: palette.muted, dim: palette.noColor, href: safeHref});
    case 'plain':
      return safeHref ? style(text, {href: safeHref}) : text;
  }
}

function renderMessageAnsi(line: DisplayLine, palette: ThemePalette, symbols: SymbolSet): string {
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
        ? style(`${symbols.brand} `, {fg: palette.assistantBadge ?? palette.accent, dim: palette.noColor})
        : line.kind === 'plan'
          ? style(`${symbols.bullet} `, {fg: palette.accent, dim: palette.noColor})
          : line.kind === 'participant'
            ? style('○ ', {fg: palette.muted, dim: palette.noColor})
            : line.kind === 'summary' || line.kind === 'tool'
              ? style(`${symbols.dot} `, {fg: palette.dim, dim: palette.noColor})
              : '';
    const rail = line.rail ? style(railGlyph, {fg: railColor, dim: palette.noColor}) : '';
    const text = line.kind === 'error' ? `${symbols.err} ${line.text || 'Error'}` : line.text || ' ';
    const dim = (line.kind === 'summary' || line.kind === 'tool') && palette.noColor;
    return rail + badge + style(text, {fg: labelColor, bold: true, dim});
  }

  if (line.spans) {
    if (!line.text) return '';
    const indent = line.indent ? '  ' : '';
    return indent + line.spans.map(s => styleSpan(s, palette)).join('');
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
  const rail = line.rail
    ? style(railGlyph, {fg: railColor, dim: line.rail === 'you' ? true : palette.noColor})
    : '';
  const indent = line.indent && line.text ? '  ' : '';
  return rail + indent + style(line.text, {fg: textColor, dim: dimBody});
}

type StatusSegment = {text: string; fg?: string; bold?: boolean; dim?: boolean; priority: number};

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

export function renderSidePanelLines(opts: {
  width: number;
  height: number;
  mode: 'split' | 'drawer';
  tab: PanelTab;
  data: DotPanelData;
  palette: ThemePalette;
  symbols: SymbolSet;
  scrollOffset: number;
  selectedId?: string;
  focused: boolean;
}): string[] {
  const {width, height, mode, tab, data, palette, symbols, scrollOffset, selectedId, focused} = opts;
  const prefixRaw = mode === 'split' ? `${symbols.quoteRail} ` : ' ';
  const prefixWidth = stringWidth(prefixRaw);
  const inner = Math.max(1, width - prefixWidth - 1);
  const dividerColor = focused ? palette.borderAccent : palette.border;
  const prefix = mode === 'split' ? style(prefixRaw, {fg: dividerColor, dim: !focused && palette.noColor}) : prefixRaw;

  const wrapRow = (content: string) => padRight(prefix + content, width);

  const allRows = buildPanelRows(tab, data, palette, symbols);
  const selectedRow = selectedId
    ? allRows.find(r => r.type === 'item' && r.itemId === selectedId)
    : undefined;
  const hasDetail = !!(selectedRow && selectedRow.type === 'item');
  const listH = panelListHeight(height, hasDetail);
  const maxScroll = maxPanelScroll(allRows.length, listH);
  const clampedScroll = Math.max(0, Math.min(scrollOffset, maxScroll));
  const scrollable = maxScroll > 0;
  const contentWidth = scrollable ? Math.max(1, inner - 2) : inner;

  const lines: string[] = [];

  // Row 0: header
  const profileName = data.profile?.name ?? 'Dot';
  const checkIn = inner >= 30 ? formatRelativeTime(data.profile?.lastCheckInAt) : '';
  const statusRight = data.loading
    ? 'syncing…'
    : data.profile
      ? [data.profile.paused ? 'paused' : data.profile.status, checkIn].filter(Boolean).join(` ${symbols.dot} `)
      : '';
  const safeRight = truncatePlain(statusRight, Math.max(0, Math.floor(inner * 0.42)));
  const leftBudget = Math.max(1, inner - stringWidth(safeRight) - (safeRight ? 1 : 0));
  const safeName = truncateEllipsis(`${symbols.brand} ${profileName}`, leftBudget);
  const headerGap = Math.max(0, inner - stringWidth(safeName) - stringWidth(safeRight));
  lines.push(
    wrapRow(
      style(safeName, {fg: palette.accent, bold: true}) +
        (safeRight
          ? ' '.repeat(headerGap) +
            style(safeRight, {fg: data.profile?.paused ? palette.warning : palette.muted, dim: palette.noColor})
          : ''),
    ),
  );

  // Row 1: tabs
  const tabRanges = computeTabRanges(inner);
  const tabsStr = tabRanges
    .map((range, idx) => {
      const active = range.id === tab;
      return (
        (idx > 0 ? '  ' : '') +
        style(range.label, {
          fg: active ? palette.accent : palette.dim,
          bold: active,
          underline: active,
          dim: !active && palette.noColor,
        })
      );
    })
    .join('');
  lines.push(wrapRow(tabsStr));

  // Row 2: top rule
  lines.push(wrapRow(style(symbols.rule.repeat(inner), {fg: dividerColor, dim: !focused && palette.noColor})));

  // Body rows
  const thumbSize = scrollable ? Math.max(1, Math.round((listH * listH) / allRows.length)) : 0;
  const thumbStart =
    scrollable && maxScroll > 0
      ? Math.round((clampedScroll / maxScroll) * Math.max(0, listH - thumbSize))
      : 0;

  for (let i = 0; i < listH; i++) {
    const row = allRows[clampedScroll + i];
    const inThumb = i >= thumbStart && i < thumbStart + thumbSize;
    const scrollSuffix = scrollable
      ? ' ' + style(inThumb ? '┃' : '│', {fg: inThumb ? palette.accent : palette.border, dim: palette.noColor})
      : '';

    if (!row || row.type === 'blank') {
      lines.push(wrapRow(' '.repeat(contentWidth) + scrollSuffix));
      continue;
    }
    if (row.type === 'section') {
      const meta = row.meta ? truncatePlain(row.meta, Math.max(0, Math.floor(contentWidth * 0.5))) : '';
      const title = truncatePlain(row.title, Math.max(1, contentWidth - stringWidth(meta) - (meta ? 1 : 0)));
      const gap = Math.max(0, contentWidth - stringWidth(title) - stringWidth(meta));
      lines.push(
        wrapRow(
          style(title, {fg: palette.gold, bold: true, dim: palette.noColor}) +
            ' '.repeat(gap) +
            (meta ? style(meta, {fg: palette.dim, dim: palette.noColor}) : '') +
            scrollSuffix,
        ),
      );
      continue;
    }
    if (row.type === 'note') {
      const txt = truncateEllipsis(` ${row.text}`, contentWidth);
      const pad = ' '.repeat(Math.max(0, contentWidth - stringWidth(txt)));
      lines.push(wrapRow(style(txt, {fg: row.color ?? palette.muted, dim: palette.noColor}) + pad + scrollSuffix));
      continue;
    }

    const isSelected = row.itemId === selectedId;
    const meta = row.meta ? truncatePlain(row.meta, Math.max(0, Math.floor(contentWidth * 0.45))) : '';
    const lead = isSelected ? `${symbols.prompt} ` : ` ${row.icon} `;
    const leadW = stringWidth(lead);
    const labelBudget = Math.max(1, contentWidth - leadW - stringWidth(meta) - (meta ? 1 : 0));
    const label = truncateEllipsis(row.label, labelBudget);
    const gap = Math.max(0, contentWidth - leadW - stringWidth(label) - stringWidth(meta));
    lines.push(
      wrapRow(
        style(lead, {fg: isSelected ? palette.accent : row.iconColor ?? palette.accent, bold: isSelected}) +
          style(label, {
            fg: isSelected ? palette.accent : row.labelColor,
            bold: isSelected || row.bold,
            inverse: isSelected && palette.noColor,
          }) +
          ' '.repeat(gap) +
          (meta
            ? style(meta, {fg: isSelected ? palette.accent : row.metaColor ?? palette.dim, dim: !isSelected && palette.noColor})
            : '') +
          scrollSuffix,
      ),
    );
  }

  // Detail strip when an item is selected
  if (hasDetail && selectedRow && selectedRow.type === 'item' && height - 5 >= 6) {
    lines.push(wrapRow(style(symbols.rule.repeat(inner), {fg: palette.borderMuted ?? palette.border, dim: palette.noColor})));
    lines.push(wrapRow(style(truncateEllipsis(selectedRow.detailTitle ?? selectedRow.label, inner), {fg: palette.accent, bold: true})));
    lines.push(wrapRow(style(truncateEllipsis(selectedRow.detailMeta ?? selectedRow.meta ?? '', inner), {fg: palette.muted, dim: palette.noColor})));
  }

  // Bottom rule & footer
  lines.push(wrapRow(style(symbols.rule.repeat(inner), {fg: palette.border, dim: palette.noColor})));
  const footerLeft = inner >= 26 ? 'r Refresh' : 'r';
  const footerRight = mode === 'drawer' ? 'Esc Back' : inner >= 26 ? 'Ctrl+B Hide' : 'Ctrl+B';
  const rightStart = Math.max(stringWidth(footerLeft) + 1, inner - stringWidth(footerRight));
  const footerGap = Math.max(1, rightStart - stringWidth(footerLeft));
  lines.push(
    wrapRow(
      style(footerLeft, {fg: palette.muted, dim: palette.noColor}) +
        ' '.repeat(footerGap) +
        style(footerRight, {fg: palette.dim, dim: palette.noColor}),
    ),
  );

  while (lines.length < height) lines.push(wrapRow(''));
  return lines.slice(0, height);
}

export function renderAppFrame(p: ChatScreenProps): RenderedFrame {
  const config = p.uiConfig ?? DEFAULT_UI_CONFIG;
  const palette = resolveTheme(config.theme, config.colorBlindMode);
  const symbols = resolveSymbols(config.symbolPreset);
  const shape = config.composerShape;

  const baseLayout = resolvePanelLayout(p.columns, config.panel, !!p.panelData);
  const openLayout = p.panelData ? resolvePanelLayout(p.columns, 'on', true) : baseLayout;
  const progress =
    p.panelProgress !== undefined
      ? Math.max(0, Math.min(1, p.panelProgress))
      : baseLayout.mode === 'hidden'
        ? 0
        : 1;
  const animatedPanelWidth = p.panelData ? Math.round(openLayout.panelWidth * progress) : 0;
  const effectiveMode: 'hidden' | 'split' | 'drawer' =
    !p.panelData || animatedPanelWidth <= 0 ? 'hidden' : openLayout.mode;
  const chatColumns =
    effectiveMode === 'split'
      ? Math.max(20, Math.min(p.columns - animatedPanelWidth, 102))
      : p.columns;
  const chatBoxWidth = Math.min(chatColumns, 102);
  const inner = Math.max(1, Math.min(chatColumns - 2, 100));
  const textWidth = composerTextWidth(inner, shape);
  const inputLines = p.input ? composerViewport(p.input, p.inputCursor, textWidth, p.secret) : [];
  const inputHeight = p.input ? inputLines.length : 1;
  const fixedChrome = chromeRowCount(shape);
  const approvalHeight = p.request ? 4 : 0;
  const needed = 1 + fixedChrome + inputHeight + approvalHeight;

  if (p.columns < 20 || p.rows < Math.max(8, needed)) {
    return {
      lines: [`Terminal too small (min 20×${Math.max(8, needed)})`],
      cursor: null,
    };
  }

  const activeOverlay: OverlayState | null =
    p.overlay ?? (p.helpOpen ? {kind: 'help', scroll: p.helpScroll ?? 0} : null);

  const finalizeFrame = (lines: string[], cursor: CursorPosition | null): RenderedFrame => {
    if (!activeOverlay) return {lines, cursor};
    const overlaid = composeOverlay(lines, p.columns, p.rows, activeOverlay, config, palette, symbols);
    return {lines: overlaid.lines, cursor: null};
  };

  if (effectiveMode === 'drawer' && animatedPanelWidth >= openLayout.panelWidth && p.panelData) {
    const drawerLines = renderSidePanelLines({
      width: openLayout.panelWidth,
      height: Math.max(8, p.rows - 1),
      mode: 'drawer',
      tab: config.panelTab,
      data: p.panelData,
      palette,
      symbols,
      scrollOffset: p.panelScroll ?? 0,
      selectedId: p.panelSelectedId,
      focused: true,
    });
    return finalizeFrame(drawerLines, null);
  }

  const maxRowBudget = Math.max(1, p.rows - 1 - fixedChrome - inputHeight - approvalHeight);
  const effectiveBudget = Math.min(p.rowBudget, maxRowBudget);
  const totalHeight = effectiveBudget + approvalHeight + fixedChrome + inputHeight;

  const end = Math.max(0, p.lines.length - p.offset);
  const visible = p.lines.slice(Math.max(0, end - effectiveBudget), end);

  const chatLines: string[] = [];
  const padChat = (content: string) => padRight(' ' + content, chatBoxWidth);

  // Messages anchored to bottom of viewport
  const topBlanks = Math.max(0, effectiveBudget - visible.length);
  for (let i = 0; i < topBlanks; i++) chatLines.push(padChat(''));
  for (const line of visible) {
    chatLines.push(padChat(renderMessageAnsi(line, palette, symbols)));
  }

  // Optional 4-row approval callout
  if (p.request) {
    const approval = approvalPresentation(p.request);
    const rail = style(`${symbols.userRail} `, {fg: palette.warning, dim: palette.noColor});
    const detailLines = approval.detail ? wrapText(approval.detail, Math.max(1, inner - 2)).slice(0, 2) : [];
    const approvalRows: string[] = [
      rail +
        style(
          truncatePlain(`${symbols.warn} ${approval.title}${p.pendingCount > 1 ? ` (${p.pendingCount})` : ''}`, Math.max(1, inner - 2)),
          {fg: palette.warning, bold: true},
        ),
    ];
    for (const dl of detailLines) approvalRows.push(rail + dl);
    while (approvalRows.length < 3) approvalRows.push(rail);
    approvalRows.push(
      rail + style(truncatePlain('/details · /allow · /deny · /answer <JSON>', Math.max(1, inner - 2)), {fg: palette.muted, dim: palette.noColor}),
    );
    for (const ar of approvalRows) chatLines.push(padChat(ar));
  }

  const tone = classifyStatus(p.status, !!p.request);
  const chipColor = toneColor(tone, palette);
  const ruleColor = toneBorderColor(tone, palette);
  const glyph = toneGlyph(tone, symbols, p.spinnerFrame ?? 0);

  const chipText =
    p.offset > 0
      ? `${symbols.up} ${p.offset} lines ${symbols.dot} End`
      : p.request
        ? `${glyph} Approval${p.pendingCount > 1 ? ` (${p.pendingCount})` : ''}`
        : p.toast
          ? `${symbols.ok} ${p.toast}`
          : p.loadingOlder
            ? `${symbols.busy[(p.spinnerFrame ?? 0) % symbols.busy.length]} Loading history`
            : `${glyph} ${p.status}${config.tokenRate && p.tokenRate && p.tokenRate > 0 ? ` ${symbols.dot} ${Math.round(p.tokenRate)}t/s` : ''}`;

  const renderTopRuleChip = () => {
    const safeChip = truncateEllipsis(chipText, Math.max(0, inner - 4));
    const chipLabel = safeChip ? ` ${safeChip} ` : '';
    const chipW = stringWidth(chipLabel);
    const leftLen = Math.max(1, inner - chipW - 1);
    const rightLen = Math.max(0, inner - leftLen - chipW);
    const chipFg = p.offset > 0 || p.toast ? palette.accent : chipColor;
    const chipBold = tone !== 'ready' || p.offset > 0 || !!p.toast;
    return padChat(
      style(symbols.rule.repeat(leftLen), {fg: ruleColor, dim: palette.noColor}) +
        (chipLabel
          ? style(chipLabel, {
              fg: chipFg,
              bold: chipBold,
              dim: !chipBold && palette.noColor,
            })
          : '') +
        style(symbols.rule.repeat(rightLen), {fg: ruleColor, dim: palette.noColor}),
    );
  };

  const renderBottomRule = () => padChat(style(symbols.rule.repeat(inner), {fg: palette.border, dim: palette.noColor}));

  const renderBoxTop = () => {
    const safeChip = truncateEllipsis(chipText, Math.max(0, inner - 6));
    const chipLabel = safeChip ? ` ${safeChip} ` : '';
    const chipW = stringWidth(chipLabel);
    const leftPad = 2;
    const rightFill = Math.max(0, inner - 2 - leftPad - chipW);
    return padChat(
      style(symbols.box.tl + symbols.box.h.repeat(leftPad), {fg: ruleColor, dim: palette.noColor}) +
        (chipLabel ? style(chipLabel, {fg: p.offset > 0 ? palette.accent : chipColor, bold: tone !== 'ready'}) : '') +
        style(symbols.box.h.repeat(rightFill) + symbols.box.tr, {fg: ruleColor, dim: palette.noColor}),
    );
  };

  const renderBoxBottom = () =>
    padChat(style(symbols.box.bl + symbols.box.h.repeat(Math.max(0, inner - 2)) + symbols.box.br, {fg: palette.border, dim: palette.noColor}));

  const {brand, mode} = parseTitleParts(p.title);
  const renderStatusLine = (includeChip: boolean) => {
    const sep = ` ${symbols.sepLeft} `;
    const showPanelBtn = !!p.panelData && inner >= 32 && p.offset === 0;
    const rightHint =
      p.offset > 0
        ? `${symbols.up} History ${symbols.dot} End latest`
        : showPanelBtn
          ? `Panel ${symbols.dot} /help`
          : '/help';
    const rightText = truncatePlain(rightHint, Math.max(0, Math.floor(inner / 2)));
    const rightWidth = stringWidth(rightText);

    const rawLeft: StatusSegment[] = [{text: `${symbols.brand} ${brand}`, fg: palette.statusModel, bold: true, priority: 0}];
    if (mode) rawLeft.push({text: mode, fg: palette.statusMeta, dim: palette.noColor, priority: 1});
    if (includeChip) rawLeft.push({text: chipText, fg: chipColor, bold: tone !== 'ready', priority: 1});
    if (p.messageCount && p.messageCount > 0) {
      const historyPart = p.hasOlderHistory
        ? `${p.messageCount} msgs ${symbols.dot} older ${symbols.up}`
        : `${p.messageCount} msgs`;
      rawLeft.push({text: historyPart, fg: palette.dim, dim: palette.noColor, priority: 2});
    }
    const hiddenParts: string[] = [];
    if (p.hiddenThinkingCount && p.hiddenThinkingCount > 0) hiddenParts.push(`${p.hiddenThinkingCount} thinking`);
    if (p.hiddenToolCount && p.hiddenToolCount > 0) hiddenParts.push(`${p.hiddenToolCount} tools`);
    if (hiddenParts.length) {
      rawLeft.push({text: `${hiddenParts.join(', ')} hidden`, fg: palette.dim, dim: palette.noColor, priority: 3});
    }

    const leftBudget = Math.max(0, inner - rightWidth - (rightWidth > 0 ? 2 : 0));
    const fittedLeft = fitSegments(rawLeft, sep, leftBudget);
    const leftWidth = fittedLeft.reduce(
      (acc, seg, idx) => acc + stringWidth(seg.text) + (idx > 0 ? stringWidth(sep) : 0),
      0,
    );
    const bg = !config.statusLineTransparent && !palette.noColor ? palette.statusBg : undefined;

    let out = fittedLeft
      .map(
        (seg, idx) =>
          (idx > 0 ? style(sep, {fg: palette.statusSep, bg, dim: palette.noColor}) : '') +
          style(seg.text, {fg: seg.fg, bg, bold: seg.bold, dim: seg.dim}),
      )
      .join('');

    const hasRight = rightWidth > 0 && leftWidth + rightWidth + 1 <= inner;
    if (hasRight) {
      const gap = Math.max(1, inner - leftWidth - rightWidth);
      out += bg ? style(' '.repeat(gap), {bg}) : ' '.repeat(gap);
      out += style(rightText, {fg: p.offset > 0 ? palette.accent : palette.dim, bg, dim: palette.noColor});
    } else if (bg && leftWidth < inner) {
      out += style(' '.repeat(inner - leftWidth), {bg});
    }
    return padChat(out);
  };

  // Composer rows + exact 1-based hardware cursor coordinates for OS IME!
  let cursorRow1 = 1;
  let cursorCol1 = 4;
  const promptGlyph = shape === 'band' ? `${symbols.bandPrompt} ` : `${symbols.prompt} `;
  const promptW = stringWidth(promptGlyph);
  const contGlyph = ' '.repeat(promptW);
  const gutterColOffset = shape === 'box' ? 2 + promptW : promptW;

  const pushComposerRows = () => {
    const startRow1 = chatLines.length + 1;
    if (!p.input) {
      cursorRow1 = startRow1;
      cursorCol1 = 2 + gutterColOffset;
      const ph = truncatePlain(p.placeholder, Math.max(0, textWidth));
      const innerContent =
        style(promptGlyph, {fg: palette.accent, bold: true}) +
        style(ph, {fg: palette.dim, dim: palette.noColor});
      if (shape === 'box') {
        const pad = ' '.repeat(Math.max(0, textWidth - stringWidth(ph)));
        const border = style(symbols.box.v, {fg: palette.border, dim: palette.noColor});
        chatLines.push(padChat(`${border} ${innerContent}${pad} ${border}`));
      } else {
        chatLines.push(padChat(innerContent));
      }
      return;
    }

    inputLines.forEach((line, rowIdx) => {
      const gutter = rowIdx === 0 ? promptGlyph : contGlyph;
      let textOut = '';
      let used = 0;
      for (const cell of line) {
        if (cell.cursor) {
          cursorRow1 = startRow1 + rowIdx;
          cursorCol1 = 2 + gutterColOffset + used;
        }
        textOut += cell.text;
        used += stringWidth(cell.text);
      }
      const styledGutter = style(gutter, {fg: palette.accent, bold: rowIdx === 0});
      if (shape === 'box') {
        const pad = ' '.repeat(Math.max(0, textWidth - used));
        const border = style(symbols.box.v, {fg: palette.border, dim: palette.noColor});
        chatLines.push(padChat(`${border} ${styledGutter}${textOut}${pad} ${border}`));
      } else {
        chatLines.push(padChat(styledGutter + textOut));
      }
    });
  };

  if (shape === 'claude') {
    chatLines.push(renderTopRuleChip());
    pushComposerRows();
    chatLines.push(renderBottomRule());
    chatLines.push(renderStatusLine(false));
  } else if (shape === 'rule') {
    chatLines.push(renderTopRuleChip());
    pushComposerRows();
    chatLines.push(renderStatusLine(false));
  } else if (shape === 'box') {
    chatLines.push(renderBoxTop());
    pushComposerRows();
    chatLines.push(renderBoxBottom());
    chatLines.push(renderStatusLine(false));
  } else if (shape === 'band') {
    chatLines.push(renderStatusLine(true));
    pushComposerRows();
  } else {
    pushComposerRows();
    chatLines.push(renderStatusLine(true));
  }

  const hardwareCursor: CursorPosition = {
    row: cursorRow1,
    col: Math.min(chatBoxWidth - (shape === 'box' ? 2 : 1), cursorCol1),
    visible: !p.panelFocused && !p.busy && !activeOverlay && effectiveMode !== 'drawer',
  };

  if (effectiveMode === 'split' && p.panelData) {
    const panelLines = renderSidePanelLines({
      width: openLayout.panelWidth,
      height: totalHeight,
      mode: 'split',
      tab: config.panelTab,
      data: p.panelData,
      palette,
      symbols,
      scrollOffset: p.panelScroll ?? 0,
      selectedId: p.panelSelectedId,
      focused: !!p.panelFocused,
    });
    const combined: string[] = [];
    for (let r = 0; r < totalHeight; r++) {
      const left = padRight(chatLines[r] ?? '', chatBoxWidth);
      const rawRight = panelLines[r] ?? '';
      const right = animatedPanelWidth < openLayout.panelWidth ? sliceAnsiWidth(rawRight, animatedPanelWidth) : rawRight;
      combined.push(left + right);
    }
    return finalizeFrame(combined, hardwareCursor);
  }

  if (effectiveMode === 'drawer' && p.panelData) {
    const drawerLines = renderSidePanelLines({
      width: openLayout.panelWidth,
      height: totalHeight,
      mode: 'split',
      tab: config.panelTab,
      data: p.panelData,
      palette,
      symbols,
      scrollOffset: p.panelScroll ?? 0,
      selectedId: p.panelSelectedId,
      focused: true,
    });
    const leftVisible = Math.max(0, p.columns - animatedPanelWidth);
    const combined: string[] = [];
    for (let r = 0; r < totalHeight; r++) {
      const left = leftVisible > 0 ? sliceAnsiWidth(chatLines[r] ?? '', leftVisible) : '';
      const right = sliceAnsiWidth(drawerLines[r] ?? '', animatedPanelWidth);
      combined.push(left + right);
    }
    return finalizeFrame(combined, null);
  }

  const safeLines = chatLines.map(line =>
    visibleWidth(line) > p.columns ? sliceAnsiWidth(line, p.columns) : line,
  );
  return finalizeFrame(safeLines, hardwareCursor);
}
