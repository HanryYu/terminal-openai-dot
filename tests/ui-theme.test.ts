import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import stringWidth from 'string-width';
import {DEFAULT_UI_CONFIG,formatUiConfig,loadUiConfig,saveUiConfig} from '../src/ui-config.js';
import {resolveTheme} from '../src/theme.js';
import {resolveSymbols} from '../src/symbols.js';
import {formatMarkdownLines} from '../src/markdown.js';

test('ui-config defaults align with omp settings and persist cleanly', () => {
  assert.equal(DEFAULT_UI_CONFIG.theme, 'titanium');
  assert.equal(DEFAULT_UI_CONFIG.symbolPreset, 'nerd');
  assert.equal(DEFAULT_UI_CONFIG.composerShape, 'claude');
  assert.equal(DEFAULT_UI_CONFIG.statusLineTransparent, true);
  assert.equal(DEFAULT_UI_CONFIG.colorBlindMode, true);
  assert.equal(DEFAULT_UI_CONFIG.hideThinkingBlock, true);
  assert.equal(DEFAULT_UI_CONFIG.hideToolActivity, true);
  assert.equal(DEFAULT_UI_CONFIG.tokenRate, true);
  assert.equal(DEFAULT_UI_CONFIG.showProgress, true);
  assert.equal(DEFAULT_UI_CONFIG.notifications, true);
  assert.equal('mouseEnabled' in DEFAULT_UI_CONFIG, false);

  const dir = mkdtempSync(join(tmpdir(), 'dot-tui-cfg-'));
  try {
    const file = join(dir, 'ui.json');
    saveUiConfig({...DEFAULT_UI_CONFIG, theme: 'light', composerShape: 'box', symbolPreset: 'ascii', notifications: false}, file);
    const loaded = loadUiConfig({}, file);
    assert.equal(loaded.theme, 'light');
    assert.equal(loaded.composerShape, 'box');
    assert.equal(loaded.symbolPreset, 'ascii');
    assert.equal(loaded.notifications, false);
    assert.equal('mouseEnabled' in loaded, false);

    const envOverridden = loadUiConfig({DOT_TUI_THEME: 'titanium', DOT_TUI_COMPOSER: 'rule', DOT_TUI_COLORBLIND: 'false', DOT_TUI_NOTIFY: 'on', DOT_TUI_MOUSE: 'off'}, file);
    assert.equal(envOverridden.theme, 'titanium');
    assert.equal(envOverridden.composerShape, 'rule');
    assert.equal(envOverridden.colorBlindMode, false);
    assert.equal(envOverridden.notifications, true);
    assert.equal('mouseEnabled' in envOverridden, false);
    writeFileSync(file, JSON.stringify({...loaded, mouseEnabled: true}));
    assert.equal('mouseEnabled' in loadUiConfig({DOT_TUI_MOUSE: 'on'}, file), false);

    const dumb = loadUiConfig({TERM: 'dumb'}, join(dir, 'missing.json'));
    assert.equal(dumb.symbolPreset, 'ascii');
    assert.match(formatUiConfig(loaded), /composer: box/);
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('titanium and light themes respect colorBlindMode and NO_COLOR', () => {
  const cb = resolveTheme('titanium', true, false);
  const normal = resolveTheme('titanium', false, false);
  assert.equal(cb.accent, '#00b4ff');
  assert.equal(cb.success, '#00b4ff');
  assert.equal(normal.success, '#00ff88');
  assert.equal(cb.mdCode, '#d4c090');
  assert.equal(normal.mdCode, '#00ff88');

  const lightCb = resolveTheme('light', true, false);
  assert.equal(lightCb.accent, '#005f87');
  assert.equal(lightCb.success, '#0451a5');

  const mono = resolveTheme('titanium', true, true);
  assert.equal(mono.noColor, true);
  assert.equal(mono.accent, undefined);
  assert.equal(mono.error, undefined);
  assert.equal(mono.warning, undefined);
});

test('symbol presets keep single-cell alignment widths predictable', () => {
  for (const preset of ['nerd', 'unicode', 'ascii'] as const) {
    const s = resolveSymbols(preset);
    assert.equal(stringWidth(s.prompt), 1, `${preset}.prompt`);
    assert.equal(stringWidth(s.rule), 1, `${preset}.rule`);
    assert.equal(stringWidth(s.userRail), 1, `${preset}.userRail`);
    assert.equal(stringWidth(s.sepLeft), 1, `${preset}.sepLeft`);
    assert.equal(stringWidth(s.ok), 1, `${preset}.ok`);
    assert.equal(stringWidth(s.err), 1, `${preset}.err`);
    assert.equal(stringWidth(s.warn), 1, `${preset}.warn`);
  }
});

test('markdown formatter styles headings, lists, inline code and code fences within width', () => {
  const symbols = resolveSymbols('unicode');
  const sample = [
    '# 标题 Title',
    '- **重点**：运行 `npm test` 验证。',
    '1. 第二步检查 👨‍👩‍👧‍👦 宽度',
    '> 引用说明',
    '```ts',
    'const x = 42;',
    '```',
    '---',
  ].join('\n');

  const lines = formatMarkdownLines(sample, 24, symbols);
  for (const line of lines) {
    const plain = line.map(s => s.text).join('');
    assert.ok(stringWidth(plain) <= 24, `overflow (${stringWidth(plain)}): ${plain}`);
  }
  const allSpans = lines.flat();
  assert.ok(allSpans.some(s => s.role === 'heading' && s.text.includes('标题')));
  assert.ok(allSpans.some(s => s.role === 'bold' && s.text === '重点'));
  assert.ok(allSpans.some(s => s.role === 'code' && s.text === 'npm test'));
  assert.ok(allSpans.some(s => s.role === 'bullet'));
  assert.ok(allSpans.some(s => s.role === 'quote' && s.text.includes('引用')));
  assert.ok(allSpans.some(s => s.role === 'codeKeyword' && s.text === 'const'));
  assert.ok(allSpans.some(s => s.role === 'codeNumber' && s.text === '42'));
  assert.ok(allSpans.some(s => s.role === 'hr'));
});

test('markdown renders tables, links, checklists, italics, strikethrough, quotes, and preserves snake_case', () => {
  const symbols = resolveSymbols('unicode');
  const rich = [
    '## **周报**与 [项目文档](https://example.com/doc)',
    '### 关键指标',
    '| 模块 | 状态 | 耗时 |',
    '| :--- | :---: | ---: |',
    '| 渲染器 | **正常** | `0.5ms` |',
    '| 侧边栏 | 已接入 | 12ms |',
    '',
    '- [x] 完成 `renderAppFrame` 与 *斜体* 及 ~~旧实现~~',
    '- [ ] 保持 snake_case_var 不被破坏',
    '> **提示**：访问 <https://chatgpt.com> 查看详情',
    '```ts',
    '// 注释',
    'export const name = "dot";',
    '```',
  ].join('\n');

  const lines = formatMarkdownLines(rich, 54, symbols);
  const plainLines = lines.map(l => l.map(s => s.text).join(''));
  for (const plain of plainLines) {
    assert.ok(stringWidth(plain) <= 54, `overflow (${stringWidth(plain)}): ${plain}`);
  }
  const joined = plainLines.join('\n');
  assert.ok(!joined.includes('**'), 'raw bold markers leaked');
  assert.ok(!joined.includes('~~'), 'raw strikethrough markers leaked');
  assert.ok(!joined.includes('](https://'), 'raw link syntax leaked');
  assert.ok(!joined.includes('| :--- |'), 'raw table separator leaked');
  assert.ok(joined.includes('╭') && joined.includes('╰'), 'table/code box borders missing');
  assert.ok(joined.includes('snake_case_var'), 'snake_case was mangled');

  const spans = lines.flat();
  assert.ok(spans.some(s => s.role === 'link' && s.text === '项目文档' && s.href === 'https://example.com/doc'));
  assert.ok(spans.some(s => s.role === 'link' && s.href === 'https://chatgpt.com'));
  assert.ok(spans.some(s => s.role === 'headingSub' && s.text.includes('关键指标')));
  assert.ok(spans.some(s => s.role === 'tableHeader' && s.text === '模块'));
  assert.ok(spans.some(s => s.role === 'checkDone'));
  assert.ok(spans.some(s => s.role === 'checkTodo'));
  assert.ok(spans.some(s => s.role === 'italic' && s.text === '斜体'));
  assert.ok(spans.some(s => s.role === 'strike' && s.text === '旧实现'));
  assert.ok(spans.some(s => s.role === 'codeComment' && s.text.includes('注释')));
  assert.ok(spans.some(s => s.role === 'codeString' && s.text === '"dot"'));
});
