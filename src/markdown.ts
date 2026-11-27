import stringWidth from 'string-width';
import type {SymbolSet} from './symbols.js';

export type SpanRole =
  | 'plain'
  | 'bold'
  | 'italic'
  | 'boldItalic'
  | 'strike'
  | 'code'
  | 'link'
  | 'heading'
  | 'headingSub'
  | 'bullet'
  | 'checkDone'
  | 'checkTodo'
  | 'quote'
  | 'codeBlock'
  | 'codeKeyword'
  | 'codeString'
  | 'codeNumber'
  | 'codeComment'
  | 'tableHeader'
  | 'hr'
  | 'muted';

export type StyledSpan = {text: string; role: SpanRole; href?: string};
export type StyledLine = StyledSpan[];

const segmenter = new Intl.Segmenter(undefined, {granularity: 'grapheme'});
const closingPunct = /^[，。！？、；：）》】」』,.!?;:)]$/u;
const WORD_CHAR = /[A-Za-z0-9_]/;

function pushSpan(line: StyledLine, text: string, role: SpanRole, href?: string): void {
  if (!text) return;
  const last = line.at(-1);
  if (last && last.role === role && last.href === href) last.text += text;
  else line.push(href ? {text, role, href} : {text, role});
}

function unescapePlain(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, '$1');
}

function findMatchingBackticks(text: string, start: number, tickCount: number): number {
  const needle = '`'.repeat(tickCount);
  let pos = start + tickCount;
  while (pos < text.length) {
    const idx = text.indexOf(needle, pos);
    if (idx < 0) return -1;
    const beforeTick = idx > 0 && text[idx - 1] === '`';
    const afterTick = text[idx + tickCount] === '`';
    if (!beforeTick && !afterTick) return idx;
    pos = idx + 1;
  }
  return -1;
}

function parseLinkAt(text: string, start: number): {label: string; url: string; end: number} | null {
  if (text[start] !== '[') return null;
  let depth = 0;
  let i = start;
  let closeBracket = -1;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        closeBracket = i;
        break;
      }
    }
    i++;
  }
  if (closeBracket < 0 || text[closeBracket + 1] !== '(') return null;
  let parenDepth = 0;
  let j = closeBracket + 1;
  let closeParen = -1;
  while (j < text.length) {
    const ch = text[j];
    if (ch === '\\') {
      j += 2;
      continue;
    }
    if (ch === '(') parenDepth++;
    else if (ch === ')') {
      parenDepth--;
      if (parenDepth === 0) {
        closeParen = j;
        break;
      }
    }
    j++;
  }
  if (closeParen < 0) return null;
  const label = text.slice(start + 1, closeBracket);
  let url = text.slice(closeBracket + 2, closeParen).trim();
  if (url.startsWith('<') && url.endsWith('>')) url = url.slice(1, -1);
  // Strip optional link title: (https://example.com "title")
  const spaceIdx = url.search(/\s+/);
  if (spaceIdx > 0) url = url.slice(0, spaceIdx);
  return {label, url, end: closeParen + 1};
}

function stripInlineMarkers(text: string): string {
  return tokenizeInline(text, 'plain')
    .map(s => s.text)
    .join('');
}

export function tokenizeInline(text: string, baseRole: SpanRole = 'plain', depth = 0): StyledSpan[] {
  const spans: StyledSpan[] = [];
  if (!text) return [{text: '', role: baseRole}];
  if (depth > 4) return [{text: unescapePlain(text), role: baseRole}];

  let i = 0;
  let plainStart = 0;
  const flushPlain = (end: number) => {
    if (end > plainStart) {
      pushSpan(spans, unescapePlain(text.slice(plainStart, end)), baseRole);
    }
  };

  while (i < text.length) {
    const ch = text[i]!;

    // Backslash escape
    if (ch === '\\' && i + 1 < text.length && /[\\`*_{}[\]()#+\-.!|>~]/.test(text[i + 1]!)) {
      flushPlain(i);
      pushSpan(spans, text[i + 1]!, baseRole);
      i += 2;
      plainStart = i;
      continue;
    }

    // Inline code: `...` or ``...``
    if (ch === '`') {
      let tickCount = 1;
      while (text[i + tickCount] === '`') tickCount++;
      const close = findMatchingBackticks(text, i, tickCount);
      if (close > i + tickCount) {
        flushPlain(i);
        let code = text.slice(i + tickCount, close);
        if (code.length >= 2 && code.startsWith(' ') && code.endsWith(' ') && code.trim()) {
          code = code.slice(1, -1);
        }
        pushSpan(spans, code, 'code');
        i = close + tickCount;
        plainStart = i;
        continue;
      }
      i += tickCount;
      continue;
    }

    // Image: ![alt](url)
    if (ch === '!' && text[i + 1] === '[') {
      const parsed = parseLinkAt(text, i + 1);
      if (parsed) {
        flushPlain(i);
        const alt = parsed.label.trim() || 'image';
        pushSpan(spans, `[${alt}]`, 'muted', parsed.url || undefined);
        i = parsed.end;
        plainStart = i;
        continue;
      }
    }

    // Link: [label](url)
    if (ch === '[') {
      const parsed = parseLinkAt(text, i);
      if (parsed && parsed.url) {
        flushPlain(i);
        const display = stripInlineMarkers(parsed.label).trim() || parsed.url;
        pushSpan(spans, display, 'link', parsed.url);
        i = parsed.end;
        plainStart = i;
        continue;
      }
    }

    // Autolink: <https://...>
    if (ch === '<') {
      const auto = /^<(https?:\/\/[^\s<>]+)>/.exec(text.slice(i));
      if (auto) {
        flushPlain(i);
        pushSpan(spans, auto[1]!, 'link', auto[1]!);
        i += auto[0].length;
        plainStart = i;
        continue;
      }
    }

    // Bold + italic: ***...*** or ___...___
    if ((ch === '*' || ch === '_') && text[i + 1] === ch && text[i + 2] === ch) {
      const marker = ch.repeat(3);
      const close = text.indexOf(marker, i + 3);
      if (close > i + 3) {
        flushPlain(i);
        const innerRole: SpanRole = baseRole === 'plain' ? 'boldItalic' : baseRole;
        for (const s of tokenizeInline(text.slice(i + 3, close), innerRole, depth + 1)) {
          pushSpan(spans, s.text, s.role, s.href);
        }
        i = close + 3;
        plainStart = i;
        continue;
      }
    }

    // Bold: **...** or __...__
    if ((ch === '*' || ch === '_') && text[i + 1] === ch && text[i + 2] !== ch) {
      if (ch === '_' && i > 0 && WORD_CHAR.test(text[i - 1]!)) {
        i += 2;
        continue;
      }
      const marker = ch + ch;
      const close = text.indexOf(marker, i + 2);
      if (close > i + 2 && text[i + 2] !== ' ') {
        const afterOk = ch !== '_' || close + 2 >= text.length || !WORD_CHAR.test(text[close + 2]!);
        if (afterOk) {
          flushPlain(i);
          const innerRole: SpanRole =
            baseRole === 'heading' || baseRole === 'headingSub' || baseRole === 'tableHeader'
              ? baseRole
              : baseRole === 'italic'
                ? 'boldItalic'
                : 'bold';
          for (const s of tokenizeInline(text.slice(i + 2, close), innerRole, depth + 1)) {
            pushSpan(spans, s.text, s.role, s.href);
          }
          i = close + 2;
          plainStart = i;
          continue;
        }
      }
    }

    // Strikethrough: ~~...~~
    if (ch === '~' && text[i + 1] === '~') {
      const close = text.indexOf('~~', i + 2);
      if (close > i + 2) {
        flushPlain(i);
        pushSpan(spans, unescapePlain(text.slice(i + 2, close)), 'strike');
        i = close + 2;
        plainStart = i;
        continue;
      }
    }

    // Italic: *...* or _..._
    if ((ch === '*' || ch === '_') && text[i + 1] !== ch && text[i + 1] !== ' ') {
      const beforeWord = ch === '_' && i > 0 && WORD_CHAR.test(text[i - 1]!);
      if (!beforeWord) {
        let close = -1;
        let search = i + 1;
        while (search < text.length) {
          const idx = text.indexOf(ch, search);
          if (idx < 0) break;
          if (text[idx - 1] === '\\' || text[idx - 1] === ' ') {
            search = idx + 1;
            continue;
          }
          if (text[idx + 1] === ch) {
            search = idx + 2;
            continue;
          }
          if (ch === '_' && idx + 1 < text.length && WORD_CHAR.test(text[idx + 1]!)) {
            search = idx + 1;
            continue;
          }
          close = idx;
          break;
        }
        if (close > i + 1) {
          flushPlain(i);
          const innerRole: SpanRole =
            baseRole === 'heading' || baseRole === 'headingSub' || baseRole === 'tableHeader'
              ? baseRole
              : baseRole === 'bold'
                ? 'boldItalic'
                : 'italic';
          for (const s of tokenizeInline(text.slice(i + 1, close), innerRole, depth + 1)) {
            pushSpan(spans, s.text, s.role, s.href);
          }
          i = close + 1;
          plainStart = i;
          continue;
        }
      }
    }

    i++;
  }

  flushPlain(text.length);
  return spans.length ? spans : [{text: '', role: baseRole}];
}

function wrapStyledSpans(spans: StyledSpan[], width: number): StyledLine[] {
  if (width <= 0) return [[]];
  const cells: Array<{text: string; role: SpanRole; href?: string; w: number}> = [];
  for (const span of spans) {
    for (const {segment} of segmenter.segment(span.text)) {
      cells.push({text: segment, role: span.role, href: span.href, w: stringWidth(segment)});
    }
  }
  if (!cells.length) return [[{text: '', role: 'plain'}]];

  const lines: Array<Array<{text: string; role: SpanRole; href?: string; w: number}>> = [[]];
  let used = 0;
  for (const cell of cells) {
    const current = lines.at(-1)!;
    if (current.length > 0 && used + cell.w > width) {
      const prev = current.at(-1)!;
      if (closingPunct.test(cell.text) && current.length > 1 && prev.w + cell.w <= width) {
        current.pop();
        lines.push([prev, cell]);
        used = prev.w + cell.w;
      } else {
        lines.push([cell]);
        used = cell.w;
      }
    } else {
      current.push(cell);
      used += cell.w;
    }
  }

  return lines.map(row => {
    const out: StyledLine = [];
    for (const cell of row) pushSpan(out, cell.text, cell.role, cell.href);
    return out.length ? out : [{text: '', role: 'plain'}];
  });
}

function withPrefix(
  wrapped: StyledLine[],
  firstPrefix: StyledSpan,
  continuationPrefix: StyledSpan,
): StyledLine[] {
  return wrapped.map((line, i) => {
    const prefix = i === 0 ? firstPrefix : continuationPrefix;
    return prefix.text ? [prefix, ...line] : line;
  });
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue', 'def', 'default',
  'delete', 'do', 'elif', 'else', 'enum', 'export', 'extends', 'false', 'finally', 'fn', 'for',
  'from', 'func', 'function', 'if', 'impl', 'import', 'in', 'interface', 'let', 'match', 'new',
  'nil', 'none', 'null', 'pass', 'private', 'pub', 'public', 'raise', 'readonly', 'return',
  'select', 'static', 'struct', 'super', 'switch', 'this', 'throw', 'true', 'try', 'type',
  'typeof', 'undefined', 'use', 'var', 'void', 'where', 'while', 'with', 'yield',
]);

function highlightCodeLine(line: string): StyledSpan[] {
  if (!line) return [{text: '', role: 'codeBlock'}];
  const spans: StyledSpan[] = [];
  const tokenRegex =
    /(\/\/.*$|#(?!!).*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/gm;
  let last = 0;
  for (const m of line.matchAll(tokenRegex)) {
    const idx = m.index ?? 0;
    if (idx > last) pushSpan(spans, line.slice(last, idx), 'codeBlock');
    const tok = m[0];
    if (tok.startsWith('//') || tok.startsWith('#')) {
      pushSpan(spans, tok, 'codeComment');
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      pushSpan(spans, tok, 'codeString');
    } else if (/^\d/.test(tok)) {
      pushSpan(spans, tok, 'codeNumber');
    } else if (CODE_KEYWORDS.has(tok) || CODE_KEYWORDS.has(tok.toLowerCase())) {
      pushSpan(spans, tok, 'codeKeyword');
    } else {
      pushSpan(spans, tok, 'codeBlock');
    }
    last = idx + tok.length;
  }
  if (last < line.length) pushSpan(spans, line.slice(last), 'codeBlock');
  return spans.length ? spans : [{text: line, role: 'codeBlock'}];
}

// --- GFM Table parsing and rendering ---

type Align = 'left' | 'center' | 'right';

function splitTableCells(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|') && !trimmed.endsWith('\\|')) trimmed = trimmed.slice(0, -1);
  const cells: string[] = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '\\' && trimmed[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (ch === '`') {
      inCode = !inCode;
      cur += ch;
      continue;
    }
    if (ch === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

function parseTableSeparator(line: string): Align[] | null {
  if (!line.includes('|') && !line.includes('-')) return null;
  const cells = splitTableCells(line);
  if (cells.length < 1) return null;
  const aligns: Align[] = [];
  for (const cell of cells) {
    if (!/^:?-{2,}:?$/.test(cell)) return null;
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    aligns.push(left && right ? 'center' : right ? 'right' : 'left');
  }
  return aligns;
}

function alignSpans(line: StyledLine, colWidth: number, align: Align): StyledLine {
  const w = line.reduce((acc, s) => acc + stringWidth(s.text), 0);
  const pad = Math.max(0, colWidth - w);
  if (pad === 0) return line;
  if (align === 'right') return [{text: ' '.repeat(pad), role: 'plain'}, ...line];
  if (align === 'center') {
    const left = Math.floor(pad / 2);
    const right = pad - left;
    return [
      ...(left > 0 ? [{text: ' '.repeat(left), role: 'plain' as const}] : []),
      ...line,
      ...(right > 0 ? [{text: ' '.repeat(right), role: 'plain' as const}] : []),
    ];
  }
  return [...line, {text: ' '.repeat(pad), role: 'plain'}];
}

function renderTable(
  headerCells: string[],
  aligns: Align[],
  bodyRows: string[][],
  safeWidth: number,
  symbols: SymbolSet,
): StyledLine[] {
  const colCount = Math.max(headerCells.length, aligns.length, ...bodyRows.map(r => r.length));
  const normalize = (row: string[]) => Array.from({length: colCount}, (_, i) => row[i] ?? '');
  const header = normalize(headerCells);
  const rows = bodyRows.map(normalize);
  const colAligns: Align[] = Array.from({length: colCount}, (_, i) => aligns[i] ?? 'left');

  // Border overhead: left '│ ' + right ' │' + (colCount - 1) * ' │ ' = 3*colCount + 1
  const overhead = 3 * colCount + 1;
  const avail = safeWidth - overhead;

  // Fallback for ultra-narrow terminals where a box table cannot fit
  if (avail < colCount * 2) {
    const out: StyledLine[] = [];
    for (const r of rows) {
      const pairs = r
        .map((cell, idx) => `${stripInlineMarkers(header[idx] ?? '')}: ${cell}`)
        .join(' · ');
      out.push(...wrapStyledSpans(tokenizeInline(pairs), safeWidth));
    }
    return out;
  }

  // Compute natural column widths from rendered inline text
  const natural = Array.from({length: colCount}, (_, c) => {
    let maxW = Math.max(2, stringWidth(stripInlineMarkers(header[c]!)));
    for (const r of rows) {
      maxW = Math.max(maxW, stringWidth(stripInlineMarkers(r[c]!)));
    }
    return maxW;
  });

  const sumNatural = natural.reduce((a, b) => a + b, 0);
  const colWidths = [...natural];
  if (sumNatural > avail) {
    let remaining = avail;
    for (let c = 0; c < colCount; c++) {
      const share = Math.max(2, Math.floor((natural[c]! / sumNatural) * avail));
      colWidths[c] = share;
      remaining -= share;
    }
    // Distribute or trim rounding remainder
    let c = 0;
    while (remaining > 0) {
      colWidths[c % colCount]! += 1;
      remaining--;
      c++;
    }
    while (remaining < 0) {
      let maxIdx = 0;
      for (let i = 1; i < colCount; i++) if (colWidths[i]! > colWidths[maxIdx]!) maxIdx = i;
      if (colWidths[maxIdx]! <= 2) break;
      colWidths[maxIdx]! -= 1;
      remaining++;
    }
  }

  const isAscii = symbols.box.h === '-';
  const tl = isAscii ? '+' : '╭';
  const tm = isAscii ? '+' : '┬';
  const tr = isAscii ? '+' : '╮';
  const ml = isAscii ? '+' : '├';
  const mm = isAscii ? '+' : '┼';
  const mr = isAscii ? '+' : '┤';
  const bl = isAscii ? '+' : '╰';
  const bm = isAscii ? '+' : '┴';
  const br = isAscii ? '+' : '╯';
  const h = symbols.box.h;
  const v = symbols.box.v;

  const hRule = (l: string, m: string, r: string): StyledLine => [
    {text: l + colWidths.map(w => h.repeat(w + 2)).join(m) + r, role: 'hr'},
  ];

  const renderRow = (cells: string[], isHeader: boolean): StyledLine[] => {
    const wrappedCols = cells.map((cell, c) =>
      wrapStyledSpans(tokenizeInline(cell, isHeader ? 'tableHeader' : 'plain'), colWidths[c]!),
    );
    const maxLines = Math.max(1, ...wrappedCols.map(lines => lines.length));
    const rendered: StyledLine[] = [];
    for (let lineIdx = 0; lineIdx < maxLines; lineIdx++) {
      const out: StyledLine = [{text: `${v} `, role: 'hr'}];
      for (let c = 0; c < colCount; c++) {
        if (c > 0) out.push({text: ` ${v} `, role: 'hr'});
        const cellLine = wrappedCols[c]![lineIdx] ?? [{text: '', role: 'plain'}];
        for (const s of alignSpans(cellLine, colWidths[c]!, colAligns[c]!)) {
          pushSpan(out, s.text, s.role, s.href);
        }
      }
      out.push({text: ` ${v}`, role: 'hr'});
      rendered.push(out);
    }
    return rendered;
  };

  return [
    hRule(tl, tm, tr),
    ...renderRow(header, true),
    hRule(ml, mm, mr),
    ...rows.flatMap(r => renderRow(r, false)),
    hRule(bl, bm, br),
  ];
}

export function formatMarkdownLines(text: string, width: number, symbols: SymbolSet): StyledLine[] {
  const safeWidth = Math.max(1, width);
  const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const result: StyledLine[] = [];
  let inCodeFence = false;
  let fenceChar = '`';
  let fenceLen = 3;

  for (let i = 0; i < rawLines.length; i++) {
    const rawLine = rawLines[i]!;
    const trimmed = rawLine.trim();

    // Code fences: ```lang or ~~~lang
    const fenceMatch = /^(`{3,}|~{3,})\s*([^\s`~]*)\s*$/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inCodeFence) {
        inCodeFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
        const lang = fenceMatch[2];
        const prefix = lang ? `${symbols.box.tl}${symbols.box.h} ${lang} ` : `${symbols.box.tl}${symbols.box.h}`;
        const fillLen = Math.max(0, Math.min(safeWidth, 42) - stringWidth(prefix));
        result.push([{text: prefix + symbols.box.h.repeat(fillLen), role: 'muted'}]);
        continue;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inCodeFence = false;
        const bottom = symbols.box.bl + symbols.box.h.repeat(Math.max(0, Math.min(safeWidth, 32) - 1));
        result.push([{text: bottom, role: 'muted'}]);
        continue;
      }
    }

    if (inCodeFence) {
      const gutter = `${symbols.quoteRail} `;
      const innerWidth = Math.max(1, safeWidth - stringWidth(gutter));
      const highlighted = highlightCodeLine(rawLine);
      const wrapped = wrapStyledSpans(highlighted, innerWidth);
      for (const wLine of wrapped) {
        result.push([{text: gutter, role: 'muted'}, ...wLine]);
      }
      continue;
    }

    if (!trimmed) {
      result.push([{text: '', role: 'plain'}]);
      continue;
    }

    // Horizontal rule
    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      result.push([{text: symbols.rule.repeat(Math.min(safeWidth, 44)), role: 'hr'}]);
      continue;
    }

    // GFM Table: header row followed by separator row
    if (i + 1 < rawLines.length && rawLine.includes('|')) {
      const aligns = parseTableSeparator(rawLines[i + 1]!);
      if (aligns) {
        const headerCells = splitTableCells(rawLine);
        const bodyRows: string[][] = [];
        let j = i + 2;
        while (j < rawLines.length) {
          const candidate = rawLines[j]!;
          if (!candidate.trim() || !candidate.includes('|')) break;
          bodyRows.push(splitTableCells(candidate));
          j++;
        }
        result.push(...renderTable(headerCells, aligns, bodyRows, safeWidth, symbols));
        i = j - 1;
        continue;
      }
    }

    // Headings: # .. ######
    const heading = /^(#{1,6})\s+(.+?)(?:\s+#+\s*)?$/.exec(rawLine);
    if (heading) {
      const level = heading[1]!.length;
      const role: SpanRole = level <= 2 ? 'heading' : 'headingSub';
      const wrapped = wrapStyledSpans(tokenizeInline(heading[2]!, role), safeWidth);
      result.push(...wrapped);
      if (level === 1) {
        const titleW = Math.min(
          safeWidth,
          Math.max(4, wrapped[0]?.reduce((a, s) => a + stringWidth(s.text), 0) ?? 8),
        );
        result.push([{text: symbols.rule.repeat(titleW), role: 'hr'}]);
      }
      continue;
    }

    // Blockquotes: > or >>
    const quote = /^((?:>\s?)+)(.*)$/.exec(rawLine);
    if (quote) {
      const depth = (quote[1]!.match(/>/g) ?? []).length;
      const gutter = `${symbols.quoteRail} `.repeat(Math.min(depth, 3));
      const innerWidth = Math.max(1, safeWidth - stringWidth(gutter));
      const wrapped = wrapStyledSpans(tokenizeInline(quote[2]!, 'quote'), innerWidth);
      result.push(
        ...withPrefix(wrapped, {text: gutter, role: 'muted'}, {text: gutter, role: 'muted'}),
      );
      continue;
    }

    // Task checklist: - [x] / - [ ]
    const task = /^(\s*)[-*+]\s+\[([ xX])\]\s+(.+)$/.exec(rawLine);
    if (task) {
      const done = task[2]!.toLowerCase() === 'x';
      const indent = ' '.repeat(Math.min(task[1]!.length, Math.max(0, safeWidth - 6)));
      const icon = symbols.box.h === '-' ? (done ? '[x] ' : '[ ] ') : done ? `${symbols.ok} ` : '☐ ';
      const marker = `${indent}${icon}`;
      const markerWidth = stringWidth(marker);
      const innerWidth = Math.max(1, safeWidth - markerWidth);
      const wrapped = wrapStyledSpans(tokenizeInline(task[3]!, done ? 'muted' : 'plain'), innerWidth);
      result.push(
        ...withPrefix(
          wrapped,
          {text: marker, role: done ? 'checkDone' : 'checkTodo'},
          {text: ' '.repeat(markerWidth), role: 'plain'},
        ),
      );
      continue;
    }

    // Unordered list: - / * / + / •
    const unordered = /^(\s*)[-*+•]\s+(.+)$/.exec(rawLine);
    if (unordered) {
      const rawIndent = unordered[1]!.length;
      const indent = ' '.repeat(Math.min(rawIndent, Math.max(0, safeWidth - 4)));
      const level = Math.floor(rawIndent / 2);
      const glyph =
        symbols.box.h === '-'
          ? '*'
          : level === 0
            ? symbols.bullet
            : level === 1
              ? '◦'
              : '▪';
      const marker = `${indent}${glyph} `;
      const markerWidth = stringWidth(marker);
      const innerWidth = Math.max(1, safeWidth - markerWidth);
      const wrapped = wrapStyledSpans(tokenizeInline(unordered[2]!), innerWidth);
      result.push(
        ...withPrefix(
          wrapped,
          {text: marker, role: 'bullet'},
          {text: ' '.repeat(markerWidth), role: 'plain'},
        ),
      );
      continue;
    }

    // Ordered list: 1. or 1)
    const ordered = /^(\s*)(\d+[.)])\s+(.+)$/.exec(rawLine);
    if (ordered) {
      const indent = ' '.repeat(Math.min(ordered[1]!.length, Math.max(0, safeWidth - 5)));
      const marker = `${indent}${ordered[2]} `;
      const markerWidth = stringWidth(marker);
      const innerWidth = Math.max(1, safeWidth - markerWidth);
      const wrapped = wrapStyledSpans(tokenizeInline(ordered[3]!), innerWidth);
      result.push(
        ...withPrefix(
          wrapped,
          {text: marker, role: 'bullet'},
          {text: ' '.repeat(markerWidth), role: 'plain'},
        ),
      );
      continue;
    }

    // Normal paragraph line
    result.push(...wrapStyledSpans(tokenizeInline(rawLine), safeWidth));
  }

  return result;
}
