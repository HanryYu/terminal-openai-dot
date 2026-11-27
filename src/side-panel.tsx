import React from 'react';
import {Box,Text} from 'ink';
import stringWidth from 'string-width';
import {formatRelativeTime,type DotPanelData} from './cloud-panel.js';
import type {SymbolSet} from './symbols.js';
import type {ThemePalette} from './theme.js';
import type {PanelTab,PanelVisibility} from './ui-config.js';

const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});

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

export type PanelLayout = {
  mode: 'hidden' | 'split' | 'drawer';
  chatColumns: number;
  panelWidth: number;
};

export function resolvePanelLayout(
  columns: number,
  visibility: PanelVisibility,
  hasPanel: boolean,
): PanelLayout {
  if (!hasPanel || visibility === 'off') {
    return {mode: 'hidden', chatColumns: columns, panelWidth: 0};
  }
  if (columns >= 78) {
    const panelWidth =
      columns >= 104
        ? Math.max(32, Math.min(44, Math.floor(columns * 0.3)))
        : Math.max(26, Math.min(32, Math.floor(columns * 0.34)));
    const chatColumns = Math.min(columns - panelWidth, 102);
    return {mode: 'split', chatColumns, panelWidth};
  }
  if (visibility === 'on') {
    return {mode: 'drawer', chatColumns: columns, panelWidth: Math.min(columns, 102)};
  }
  return {mode: 'hidden', chatColumns: columns, panelWidth: 0};
}

export type PanelRow =
  | {type: 'blank'}
  | {type: 'section'; title: string; meta?: string}
  | {
      type: 'item';
      itemId: string;
      icon: string;
      iconColor?: string;
      label: string;
      labelColor?: string;
      meta?: string;
      metaColor?: string;
      bold?: boolean;
      detailTitle?: string;
      detailMeta?: string;
    }
  | {type: 'note'; text: string; color?: string};

export function buildPanelRows(
  tab: PanelTab,
  data: DotPanelData,
  palette: ThemePalette,
  symbols: SymbolSet,
): PanelRow[] {
  if (data.loading && !data.loadedAt) {
    return [{type: 'note', text: 'Loading Dot workspace…', color: palette.muted}];
  }
  if (data.error && !data.loadedAt) {
    return [{type: 'note', text: data.error, color: palette.error}];
  }

  if (tab === 'routines') {
    const activeCount = data.routines.filter(r => r.enabled).length;
    const rows: PanelRow[] = [
      {type: 'section', title: 'ROUTINES', meta: `${activeCount}/${data.routines.length} active`},
    ];
    if (!data.routines.length) {
      rows.push({type: 'note', text: 'No routines found', color: palette.dim});
      return rows;
    }
    for (const r of data.routines) {
      const nextRel = formatRelativeTime(r.nextRunAt);
      const lastRel = formatRelativeTime(r.lastRunAt);
      const meta = r.enabled ? nextRel || r.schedule || 'active' : 'paused';
      const detailParts = [
        r.enabled ? 'Enabled' : 'Paused',
        r.schedule || undefined,
        nextRel ? `next ${nextRel}` : undefined,
        lastRel ? `last ${lastRel}` : undefined,
      ].filter(Boolean);
      rows.push({
        type: 'item',
        itemId: `routine:${r.id}`,
        icon: r.enabled ? symbols.brand : '○',
        iconColor: r.enabled ? palette.accent : palette.dim,
        label: r.title,
        labelColor: r.enabled ? palette.text : palette.dim,
        meta,
        metaColor: r.enabled ? palette.muted : palette.dim,
        detailTitle: r.title,
        detailMeta: detailParts.join(` ${symbols.dot} `),
      });
    }
    return rows;
  }

  if (tab === 'devices') {
    const rows: PanelRow[] = [{type: 'section', title: 'COMPUTERS', meta: `${data.computers.length}`}];
    if (!data.computers.length) {
      rows.push({type: 'note', text: 'No computers found', color: palette.dim});
    } else {
      for (const c of data.computers) {
        const connected = c.status === 'connected' || c.status === 'ready' || c.status === 'cloud';
        rows.push({
          type: 'item',
          itemId: `computer:${c.id}`,
          icon: c.attached ? symbols.brand : symbols.bullet,
          iconColor: c.attached ? palette.accent : connected ? palette.success : palette.dim,
          label: c.name,
          labelColor: c.attached ? palette.assistantLabel : connected ? palette.text : palette.dim,
          meta: c.attached ? `${c.status} *` : c.status,
          metaColor: connected ? palette.muted : palette.dim,
          bold: c.attached,
          detailTitle: c.name,
          detailMeta: [c.kind === 'openai_cloud' ? 'Cloud' : 'Local', c.status, c.attached ? 'attached' : 'detached'].join(` ${symbols.dot} `),
        });
      }
    }
    rows.push({type: 'blank'});
    rows.push({type: 'section', title: 'CHANNELS'});
    if (!data.channels) {
      rows.push({type: 'note', text: 'Channel status unavailable', color: palette.dim});
    } else {
      rows.push({
        type: 'item',
        itemId: 'channel:slack',
        icon: data.channels.slackConnected ? symbols.ok : '○',
        iconColor: data.channels.slackConnected ? palette.success : palette.dim,
        label: 'Slack',
        meta: data.channels.slackConnected
          ? `${data.channels.slackWorkspaces} ws`
          : 'not linked',
        metaColor: palette.muted,
        detailTitle: 'Slack Channel',
        detailMeta: data.channels.slackConnected
          ? `Connected to ${data.channels.slackWorkspaces} workspace${data.channels.slackWorkspaces === 1 ? '' : 's'}`
          : 'Not connected',
      });
      rows.push({
        type: 'item',
        itemId: 'channel:phone',
        icon: data.channels.phoneBound ? symbols.ok : '○',
        iconColor: data.channels.phoneBound ? palette.success : palette.dim,
        label: 'Phone',
        meta: data.channels.phoneBound ? data.channels.phoneStatus ?? 'linked' : 'not linked',
        metaColor: palette.muted,
        detailTitle: 'Phone Channel',
        detailMeta: data.channels.phoneBound ? `Linked (${data.channels.phoneStatus ?? 'active'})` : 'Not linked',
      });
    }
    if (data.profile?.model || data.profile?.lastCheckInAt) {
      rows.push({type: 'blank'});
      rows.push({type: 'section', title: 'RUNTIME'});
      if (data.profile.model) {
        rows.push({type: 'note', text: `Model: ${data.profile.model}`, color: palette.muted});
      }
      if (data.profile.lastCheckInAt) {
        rows.push({
          type: 'note',
          text: `Last check-in: ${formatRelativeTime(data.profile.lastCheckInAt)}`,
          color: palette.muted,
        });
      }
    }
    return rows;
  }

  if (tab === 'plugins') {
    const enabledCount = data.plugins.filter(p => p.enabled).length;
    const rows: PanelRow[] = [
      {type: 'section', title: 'PLUGINS', meta: `${enabledCount}/${data.plugins.length} on`},
    ];
    if (!data.plugins.length) {
      rows.push({type: 'note', text: 'No plugins installed', color: palette.dim});
      return rows;
    }
    for (const p of data.plugins) {
      rows.push({
        type: 'item',
        itemId: `plugin:${p.id}`,
        icon: p.enabled ? symbols.brand : '○',
        iconColor: p.enabled ? palette.success : palette.dim,
        label: p.name,
        labelColor: p.enabled ? palette.text : palette.dim,
        meta: p.enabled ? 'on' : 'off',
        metaColor: p.enabled ? palette.muted : palette.dim,
        detailTitle: p.name,
        detailMeta: [p.enabled ? 'Enabled' : 'Disabled', p.status].filter(Boolean).join(` ${symbols.dot} `),
      });
    }
    return rows;
  }

  // Overview tab: compact executive view of all sections, still scrollable if taller than viewport.
  const rows: PanelRow[] = [];
  rows.push({type: 'section', title: 'COMPUTERS', meta: `${data.computers.length}`});
  if (!data.computers.length) {
    rows.push({type: 'note', text: 'No connected computers', color: palette.dim});
  } else {
    for (const c of data.computers.slice(0, 4)) {
      const connected = c.status === 'connected' || c.status === 'ready' || c.status === 'cloud';
      rows.push({
        type: 'item',
        itemId: `computer:${c.id}`,
        icon: c.attached ? symbols.brand : symbols.bullet,
        iconColor: c.attached ? palette.accent : connected ? palette.success : palette.dim,
        label: c.name,
        labelColor: c.attached ? palette.assistantLabel : connected ? palette.text : palette.dim,
        meta: c.attached ? `${c.status} *` : c.status,
        metaColor: connected ? palette.muted : palette.dim,
        bold: c.attached,
        detailTitle: c.name,
        detailMeta: [c.kind === 'openai_cloud' ? 'Cloud' : 'Local', c.status, c.attached ? 'attached' : 'detached'].join(` ${symbols.dot} `),
      });
    }
  }

  rows.push({type: 'blank'});

  const activeRoutines = data.routines.filter(r => r.enabled);
  rows.push({type: 'section', title: 'ROUTINES', meta: `${activeRoutines.length}/${data.routines.length} active`});
  if (!data.routines.length) {
    rows.push({type: 'note', text: 'No routines configured', color: palette.dim});
  } else {
    const shown = (activeRoutines.length ? activeRoutines : data.routines).slice(0, 6);
    for (const r of shown) {
      const nextRel = formatRelativeTime(r.nextRunAt);
      const lastRel = formatRelativeTime(r.lastRunAt);
      const meta = r.enabled ? nextRel || r.schedule || 'active' : 'paused';
      rows.push({
        type: 'item',
        itemId: `routine:${r.id}`,
        icon: r.enabled ? symbols.brand : '○',
        iconColor: r.enabled ? palette.accent : palette.dim,
        label: r.title,
        labelColor: r.enabled ? palette.text : palette.dim,
        meta,
        metaColor: r.enabled ? palette.muted : palette.dim,
        detailTitle: r.title,
        detailMeta: [r.enabled ? 'Enabled' : 'Paused', r.schedule || undefined, nextRel ? `next ${nextRel}` : undefined, lastRel ? `last ${lastRel}` : undefined]
          .filter(Boolean)
          .join(` ${symbols.dot} `),
      });
    }
    const remaining = data.routines.length - shown.length;
    if (remaining > 0) {
      rows.push({type: 'note', text: `+${remaining} more (/panel routines)`, color: palette.dim});
    }
  }

  rows.push({type: 'blank'});
  rows.push({type: 'section', title: 'CHANNELS & PLUGINS'});
  if (data.channels) {
    const parts: string[] = [];
    if (data.channels.slackConnected) {
      parts.push(data.channels.slackWorkspaces > 0 ? `Slack (${data.channels.slackWorkspaces} ws)` : 'Slack');
    }
    if (data.channels.phoneBound) parts.push('Phone');
    rows.push({
      type: 'note',
      text: parts.length ? parts.join(` ${symbols.dot} `) : 'No channels linked',
      color: parts.length ? palette.muted : palette.dim,
    });
  }
  const enabledPlugins = data.plugins.filter(p => p.enabled);
  if (data.plugins.length) {
    const preview = enabledPlugins
      .slice(0, 3)
      .map(p => p.name)
      .join(', ');
    const extra = data.plugins.length > 3 ? ` (+${data.plugins.length - 3})` : '';
    rows.push({
      type: 'note',
      text: preview ? `${preview}${extra}` : `${enabledPlugins.length}/${data.plugins.length} plugins enabled`,
      color: palette.dim,
    });
  }

  return rows;
}

export function selectableRowIndices(rows: readonly PanelRow[]): number[] {
  const indices: number[] = [];
  rows.forEach((r, i) => {
    if (r.type === 'item') indices.push(i);
  });
  return indices;
}

export function panelListHeight(totalHeight: number, hasDetail: boolean): number {
  const bodyHeight = Math.max(1, totalHeight - 5);
  return hasDetail && bodyHeight >= 6 ? bodyHeight - 3 : bodyHeight;
}

export function maxPanelScroll(rowCount: number, listHeight: number): number {
  return Math.max(0, rowCount - Math.max(1, listHeight));
}

const TAB_ITEMS: ReadonlyArray<{id: PanelTab; label: string; short: string}> = [
  {id: 'overview', label: 'All', short: 'All'},
  {id: 'routines', label: 'Routines', short: 'Auto'},
  {id: 'devices', label: 'Devices', short: 'Dev'},
  {id: 'plugins', label: 'Plugins', short: 'Apps'},
];

export type TabRange = {id: PanelTab; label: string; start: number; end: number};

export function computeTabRanges(inner: number): TabRange[] {
  const compact = inner < 30;
  const ranges: TabRange[] = [];
  let cursor = 0;
  TAB_ITEMS.forEach((item, idx) => {
    const label = compact ? item.short : item.label;
    const spacer = idx > 0 ? 2 : 0;
    const w = stringWidth(label);
    if (cursor + spacer + w > inner) return;
    cursor += spacer;
    ranges.push({id: item.id, label, start: cursor, end: cursor + w});
    cursor += w;
  });
  return ranges;
}

function footerControls(inner: number, mode: 'split' | 'drawer'): {left: string; right: string; rightStart: number} {
  const left = inner >= 26 ? 'r Refresh' : 'r';
  const right = mode === 'drawer' ? 'Esc Back' : inner >= 26 ? 'Ctrl+B Hide' : 'Ctrl+B';
  const leftW = stringWidth(left);
  const rightW = stringWidth(right);
  const rightStart = Math.max(leftW + 1, inner - rightW);
  return {left, right, rightStart};
}

export type SidePanelHit =
  | {type: 'tab'; tab: PanelTab}
  | {type: 'item'; rowIndex: number; itemId: string}
  | {type: 'refresh'}
  | {type: 'close'}
  | {type: 'body'};

export function hitTestSidePanel(
  localCol: number,
  localRow: number,
  opts: {
    width: number;
    height: number;
    mode: 'split' | 'drawer';
    tab: PanelTab;
    rows: readonly PanelRow[];
    scrollOffset: number;
    selectedId?: string;
  },
): SidePanelHit {
  const prefixWidth = opts.mode === 'split' ? 2 : 1;
  const inner = Math.max(1, opts.width - prefixWidth - 1);
  const contentCol = localCol - prefixWidth;

  if (localRow === 1) {
    for (const range of computeTabRanges(inner)) {
      if (contentCol >= range.start && contentCol < range.end) {
        return {type: 'tab', tab: range.id};
      }
    }
    return {type: 'body'};
  }

  if (localRow === opts.height - 1) {
    const {left, rightStart} = footerControls(inner, opts.mode);
    if (contentCol >= 0 && contentCol < stringWidth(left)) return {type: 'refresh'};
    if (contentCol >= rightStart && contentCol < inner) return {type: 'close'};
    return {type: 'body'};
  }

  const hasDetail = !!opts.selectedId && opts.rows.some(r => r.type === 'item' && r.itemId === opts.selectedId);
  const listH = panelListHeight(opts.height, hasDetail);
  const clampedScroll = Math.max(0, Math.min(opts.scrollOffset, maxPanelScroll(opts.rows.length, listH)));

  if (localRow >= 3 && localRow < 3 + listH) {
    const rowIndex = clampedScroll + (localRow - 3);
    const row = opts.rows[rowIndex];
    if (row && row.type === 'item') {
      return {type: 'item', rowIndex, itemId: row.itemId};
    }
  }

  return {type: 'body'};
}

export type SidePanelProps = {
  width: number;
  height: number;
  mode: 'split' | 'drawer';
  tab: PanelTab;
  data: DotPanelData;
  palette: ThemePalette;
  symbols: SymbolSet;
  scrollOffset?: number;
  selectedId?: string;
  focused?: boolean;
};

export function SidePanel({
  width,
  height,
  mode,
  tab,
  data,
  palette,
  symbols,
  scrollOffset = 0,
  selectedId,
  focused = false,
}: SidePanelProps) {
  const prefix = mode === 'split' ? `${symbols.quoteRail} ` : ' ';
  const prefixWidth = stringWidth(prefix);
  const inner = Math.max(1, width - prefixWidth - 1);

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

  const dividerColor = focused ? palette.borderAccent : palette.border;

  const renderLine = (key: string, node: React.ReactNode) => (
    <Text key={key}>
      {mode === 'split' ? (
        <Text color={dividerColor} dimColor={!focused && palette.noColor}>
          {prefix}
        </Text>
      ) : (
        prefix
      )}
      {node}
    </Text>
  );

  const profileName = data.profile?.name ?? 'Dot';
  const checkIn = inner >= 30 ? formatRelativeTime(data.profile?.lastCheckInAt) : '';
  const statusRight = data.loading
    ? 'syncing…'
    : data.profile
      ? [data.profile.paused ? 'paused' : data.profile.status, checkIn].filter(Boolean).join(` ${symbols.dot} `)
      : '';
  const safeRight = truncate(statusRight, Math.max(0, Math.floor(inner * 0.42)));
  const leftBudget = Math.max(1, inner - stringWidth(safeRight) - (safeRight ? 1 : 0));
  const safeName = truncateEllipsis(`${symbols.brand} ${profileName}`, leftBudget);
  const headerGap = Math.max(0, inner - stringWidth(safeName) - stringWidth(safeRight));

  const tabRanges = computeTabRanges(inner);
  const tabNodes = tabRanges.map((range, idx) => {
    const active = range.id === tab;
    return (
      <React.Fragment key={range.id}>
        {idx > 0 ? '  ' : ''}
        <Text
          color={active ? palette.accent : palette.dim}
          bold={active}
          underline={active}
          dimColor={!active && palette.noColor}
        >
          {range.label}
        </Text>
      </React.Fragment>
    );
  });

  const thumbSize = scrollable ? Math.max(1, Math.round((listH * listH) / allRows.length)) : 0;
  const thumbStart =
    scrollable && maxScroll > 0
      ? Math.round((clampedScroll / maxScroll) * Math.max(0, listH - thumbSize))
      : 0;

  const renderedBody: React.ReactNode[] = [];
  for (let i = 0; i < listH; i++) {
    const row = allRows[clampedScroll + i];
    const scrollChar = scrollable
      ? i >= thumbStart && i < thumbStart + thumbSize
        ? '┃'
        : '│'
      : '';
    const scrollSuffix = scrollable ? (
      <Text color={i >= thumbStart && i < thumbStart + thumbSize ? palette.accent : palette.border} dimColor={palette.noColor}>
        {' '}
        {scrollChar}
      </Text>
    ) : null;

    if (!row || row.type === 'blank') {
      renderedBody.push(
        renderLine(
          `b-${i}`,
          <>
            {' '.repeat(contentWidth)}
            {scrollSuffix}
          </>,
        ),
      );
      continue;
    }
    if (row.type === 'section') {
      const meta = row.meta ? truncate(row.meta, Math.max(0, Math.floor(contentWidth * 0.5))) : '';
      const title = truncate(row.title, Math.max(1, contentWidth - stringWidth(meta) - (meta ? 1 : 0)));
      const gap = Math.max(0, contentWidth - stringWidth(title) - stringWidth(meta));
      renderedBody.push(
        renderLine(
          `b-${i}`,
          <>
            <Text color={palette.gold} bold dimColor={palette.noColor}>
              {title}
            </Text>
            {' '.repeat(gap)}
            {meta ? (
              <Text color={palette.dim} dimColor={palette.noColor}>
                {meta}
              </Text>
            ) : null}
            {scrollSuffix}
          </>,
        ),
      );
      continue;
    }
    if (row.type === 'note') {
      const txt = truncateEllipsis(` ${row.text}`, contentWidth);
      const pad = ' '.repeat(Math.max(0, contentWidth - stringWidth(txt)));
      renderedBody.push(
        renderLine(
          `b-${i}`,
          <>
            <Text color={row.color ?? palette.muted} dimColor={palette.noColor}>
              {txt}
            </Text>
            {pad}
            {scrollSuffix}
          </>,
        ),
      );
      continue;
    }

    const isSelected = row.itemId === selectedId;
    const meta = row.meta ? truncate(row.meta, Math.max(0, Math.floor(contentWidth * 0.45))) : '';
    const lead = isSelected ? `${symbols.prompt} ` : ` ${row.icon} `;
    const leadW = stringWidth(lead);
    const labelBudget = Math.max(1, contentWidth - leadW - stringWidth(meta) - (meta ? 1 : 0));
    const label = truncateEllipsis(row.label, labelBudget);
    const gap = Math.max(0, contentWidth - leadW - stringWidth(label) - stringWidth(meta));
    renderedBody.push(
      renderLine(
        `b-${i}`,
        <>
          <Text color={isSelected ? palette.accent : row.iconColor ?? palette.accent} bold={isSelected}>
            {lead}
          </Text>
          <Text
            color={isSelected ? palette.accent : row.labelColor}
            bold={isSelected || row.bold}
            inverse={isSelected && palette.noColor}
          >
            {label}
          </Text>
          {' '.repeat(gap)}
          {meta ? (
            <Text color={isSelected ? palette.accent : row.metaColor ?? palette.dim} dimColor={!isSelected && palette.noColor}>
              {meta}
            </Text>
          ) : null}
          {scrollSuffix}
        </>,
      ),
    );
  }

  const detailNodes: React.ReactNode[] = [];
  if (hasDetail && selectedRow && selectedRow.type === 'item' && height - 5 >= 6) {
    detailNodes.push(
      renderLine(
        'detail-rule',
        <Text color={palette.borderMuted ?? palette.border} dimColor={palette.noColor}>
          {symbols.rule.repeat(inner)}
        </Text>,
      ),
    );
    detailNodes.push(
      renderLine(
        'detail-title',
        <Text color={palette.accent} bold>
          {truncateEllipsis(selectedRow.detailTitle ?? selectedRow.label, inner)}
        </Text>,
      ),
    );
    detailNodes.push(
      renderLine(
        'detail-meta',
        <Text color={palette.muted} dimColor={palette.noColor}>
          {truncateEllipsis(selectedRow.detailMeta ?? selectedRow.meta ?? '', inner)}
        </Text>,
      ),
    );
  }

  const {left: footerLeft, right: footerRight, rightStart} = footerControls(inner, mode);
  const footerGap = Math.max(1, rightStart - stringWidth(footerLeft));

  return (
    <Box flexDirection="column" width={width} height={height}>
      {renderLine(
        'header',
        <>
          <Text color={palette.accent} bold>
            {safeName}
          </Text>
          {safeRight ? (
            <>
              {' '.repeat(headerGap)}
              <Text color={data.profile?.paused ? palette.warning : palette.muted} dimColor={palette.noColor}>
                {safeRight}
              </Text>
            </>
          ) : null}
        </>,
      )}
      {renderLine('tabs', <>{tabNodes}</>)}
      {renderLine(
        'top-rule',
        <Text color={dividerColor} dimColor={!focused && palette.noColor}>
          {symbols.rule.repeat(inner)}
        </Text>,
      )}
      {renderedBody}
      {detailNodes}
      {renderLine(
        'bottom-rule',
        <Text color={palette.border} dimColor={palette.noColor}>
          {symbols.rule.repeat(inner)}
        </Text>,
      )}
      {renderLine(
        'footer',
        <>
          <Text color={palette.muted} dimColor={palette.noColor}>
            {footerLeft}
          </Text>
          {' '.repeat(footerGap)}
          <Text color={palette.dim} dimColor={palette.noColor}>
            {footerRight}
          </Text>
        </>,
      )}
    </Box>
  );
}
