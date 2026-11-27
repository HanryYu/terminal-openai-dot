import test from 'node:test';
import assert from 'node:assert/strict';
import {chromeRowCount,messageLines} from '../src/chat-screen.js';
import {createDemoPanelData} from '../src/cloud-panel.js';
import {SlideAnimator,sliceAnsiWidth} from '../src/tui/animation.js';
import {CURSOR_SHOW,SYNC_END,SYNC_START,moveTo,stripAnsi,style,visibleWidth} from '../src/tui/ansi.js';
import {computeHelpBounds,hitTestHelpOverlay} from '../src/tui/help-overlay.js';
import {SETTING_ITEMS,computeOverlayBounds,hitTestOverlay} from '../src/tui/overlays.js';
import {InputDecoder} from '../src/tui/input.js';
import {FrameScheduler,ScreenRenderer} from '../src/tui/renderer.js';
import {renderAppFrame} from '../src/tui/widgets.js';
import {COMPOSER_SHAPES,DEFAULT_UI_CONFIG} from '../src/ui-config.js';

function makeProps(overrides: Partial<Parameters<typeof renderAppFrame>[0]> = {}) {
  const cols = overrides.columns ?? 80;
  const rows = overrides.rows ?? 24;
  const uiConfig = overrides.uiConfig ?? {...DEFAULT_UI_CONFIG, symbolPreset: 'unicode' as const};
  const inner = Math.min(cols - 2, 100);
  return {
    columns: cols,
    rows,
    lines: messageLines(
      [
        {id: '1', kind: 'you', text: '你好'},
        {id: '2', kind: 'assistant', text: '收到，**开始处理**。'},
      ],
      inner,
    ),
    offset: 0,
    rowBudget: rows - 1 - chromeRowCount(uiConfig.composerShape) - 1,
    input: '',
    inputCursor: 0,
    secret: false,
    busy: false,
    placeholder: 'Message Dot',
    status: 'Ready',
    title: '● Dot · Demo',
    pendingCount: 0,
    uiConfig,
    ...overrides,
  };
}

test('initial hardware cursor lands precisely inside the composer for IME across all shapes', () => {
  const expectedCol: Record<(typeof COMPOSER_SHAPES)[number], number> = {
    claude: 4,
    rule: 4,
    borderless: 4,
    band: 5,
    box: 6,
  };

  for (const shape of COMPOSER_SHAPES) {
    const uiConfig = {...DEFAULT_UI_CONFIG, composerShape: shape, symbolPreset: 'unicode' as const};
    const frame = renderAppFrame(makeProps({uiConfig}));
    assert.ok(frame.cursor, `${shape}: missing hardware cursor`);
    assert.equal(frame.cursor.visible, true, `${shape}: cursor should be visible`);
    assert.equal(frame.cursor.col, expectedCol[shape], `${shape}: unexpected initial IME column`);
    for (const line of frame.lines) {
      assert.ok(visibleWidth(line) <= 80, `${shape}: line exceeds width (${visibleWidth(line)})`);
    }
  }
});

test('hardware cursor tracks CJK double-width characters, emoji, multiline wraps, and panel focus', () => {
  const input = '你好👨‍👩‍👧‍👦\n第二行';
  const uiConfig = {...DEFAULT_UI_CONFIG, composerShape: 'claude' as const, symbolPreset: 'unicode' as const};
  const rowBudget = 24 - 1 - chromeRowCount('claude') - 2;

  // Caret at end of line 2: '第二行' = 6 cells after col 4 -> col 10
  const atEnd = renderAppFrame(makeProps({input, inputCursor: input.length, rowBudget, uiConfig}));
  assert.ok(atEnd.cursor);
  assert.equal(atEnd.cursor.visible, true);
  assert.equal(atEnd.cursor.col, 10);

  // Caret on line 1 after '你好' (4 cells) -> col 8, one row above line 2
  const onLine1 = renderAppFrame(makeProps({input, inputCursor: 2, rowBudget, uiConfig}));
  assert.ok(onLine1.cursor);
  assert.equal(onLine1.cursor.col, 8);
  assert.equal(onLine1.cursor.row, atEnd.cursor.row - 1);

  // Panel focused hides composer hardware cursor
  const panelFocused = renderAppFrame(
    makeProps({
      columns: 130,
      input,
      inputCursor: input.length,
      rowBudget,
      uiConfig,
      panelData: createDemoPanelData(),
      panelFocused: true,
    }),
  );
  assert.equal(panelFocused.cursor?.visible, false);
});

test('ScreenRenderer emits DEC 2026 synchronized diffs, updates only changed rows, and positions hardware cursor', () => {
  const renderer = new ScreenRenderer();
  const frame1 = renderAppFrame(makeProps({input: '', inputCursor: 0}));
  const out1 = renderer.diff(frame1, 80, 24);
  assert.ok(out1.startsWith(SYNC_START));
  assert.ok(out1.endsWith(SYNC_END));
  assert.ok(out1.includes(moveTo(frame1.cursor!.row, frame1.cursor!.col) + CURSOR_SHOW));

  // Identical frame produces zero bytes
  assert.equal(renderer.diff(frame1, 80, 24), '');

  // Typing one character only redraws the composer line, not the whole 23-line screen
  const frame2 = renderAppFrame(makeProps({input: 'a', inputCursor: 1}));
  const out2 = renderer.diff(frame2, 80, 24);
  assert.ok(out2.startsWith(SYNC_START));
  assert.ok(out2.endsWith(SYNC_END));
  assert.ok(out2.length < out1.length / 3, `expected minimal diff, got ${out2.length} vs ${out1.length}`);
  assert.ok(out2.includes(moveTo(frame2.cursor!.row, frame2.cursor!.col) + CURSOR_SHOW));
  assert.equal(frame2.cursor!.col, frame1.cursor!.col + 1);
});

test('InputDecoder decodes bracketed paste across chunks, Kitty CSI-u keys, SGR mouse bursts, and CJK text', () => {
  const decoder = new InputDecoder();

  // Split bracketed paste across chunks
  assert.deepEqual(decoder.feed('\x1b[200~第一行\r\n'), []);
  const pasted = decoder.feed('第二行\x1b[201~');
  assert.deepEqual(pasted, [{type: 'paste', text: '第一行\n第二行'}]);

  // Kitty CSI-u Shift+Enter and Ctrl+C
  const kitty = decoder.feed('\x1b[13;2u\x1b[99;5u');
  assert.deepEqual(kitty, [
    {type: 'key', name: 'return', text: '', ctrl: false, meta: false, shift: true},
    {type: 'key', name: 'c', text: '', ctrl: true, meta: false, shift: false},
  ]);

  // Batched SGR mouse burst + Chinese IME text
  const mixed = decoder.feed('\x1b[<64;20;5M\x1b[<64;20;5M你好');
  assert.equal(mixed.length, 2);
  assert.equal(mixed[0]?.type, 'mouse');
  if (mixed[0]?.type === 'mouse') assert.equal(mixed[0].events.length, 2);
  assert.deepEqual(mixed[1], {type: 'key', name: '', text: '你好', ctrl: false, meta: false, shift: false});
});

test('differential split-pane rendering sustains high frame throughput', () => {
  const renderer = new ScreenRenderer();
  const panelData = createDemoPanelData();
  const start = performance.now();
  for (let i = 0; i < 300; i++) {
    const frame = renderAppFrame(
      makeProps({
        columns: 140,
        rows: 36,
        input: `中文输入测试 ${i}`,
        inputCursor: 7 + String(i).length,
        panelData,
        spinnerFrame: i % 10,
      }),
    );
    renderer.diff(frame, 140, 36);
  }
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 2000, `300 split-pane diff frames took too long: ${elapsedMs.toFixed(1)}ms`);
});

test('FrameScheduler flushes immediately when requested and coalesces rapid deferred frames', () => {
  let paints = 0;
  const scheduler = new FrameScheduler(() => {
    paints++;
  }, 16);
  scheduler.request(true);
  assert.equal(paints, 1);
  scheduler.request(false);
  scheduler.request(false);
  scheduler.request(true);
  assert.equal(paints, 2);
  scheduler.cancel();
});

test('SlideAnimator eases smoothly, exits faster than enter, and reverses mid-flight without jumping', () => {
  const anim = new SlideAnimator(false, 210, 150, false);
  assert.equal(anim.current(0), 0);
  assert.equal(anim.animateTo(true, 1000), true);
  assert.equal(anim.isAnimating(1050), true);
  const mid = anim.current(1100);
  assert.ok(mid > 0.5 && mid < 1, `expected ease-out > 0.5 at midpoint, got ${mid}`);

  // Interrupt mid-open and reverse to close cleanly from current position
  anim.animateTo(false, 1100);
  assert.equal(anim.current(1100), mid);
  assert.ok(anim.current(1150) < mid);
  assert.equal(anim.current(1400), 0);
  assert.equal(anim.isAnimating(1400), false);

  const reduced = new SlideAnimator(false, 210, 150, true);
  reduced.animateTo(true, 1000);
  assert.equal(reduced.current(1000), 1);
  assert.equal(reduced.isAnimating(1000), false);
});

test('sliceAnsiWidth preserves ANSI resets and CJK/emoji widths during slide animation frames', () => {
  const styled = style('│ ● 每日进展汇总', {fg: '#00b4ff', bold: true});
  const sliced = sliceAnsiWidth(styled, 9);
  assert.equal(visibleWidth(sliced), 9);
  assert.ok(sliced.endsWith('\x1b[0m'));

  const panelData = createDemoPanelData();
  for (const cols of [60, 80, 130]) {
    for (const progress of [0, 0.25, 0.5, 0.75, 1]) {
      const frame = renderAppFrame(makeProps({columns: cols, rows: 24, panelData, panelProgress: progress}));
      assert.ok(frame.lines.length <= 23, `cols=${cols} p=${progress}: height=${frame.lines.length}`);
      for (const line of frame.lines) {
        assert.ok(visibleWidth(line) <= cols, `cols=${cols} p=${progress}: overflow ${visibleWidth(line)}`);
      }
    }
  }
});

test('HelpOverlay overlays cleanly without touching messages, hides cursor, and hit-tests close/outside', () => {
  const panelData = createDemoPanelData();
  const frame = renderAppFrame(makeProps({columns: 100, rows: 28, panelData, helpOpen: true}));
  assert.equal(frame.cursor, null);
  const plain = frame.lines.map(stripAnsi).join('\n');
  assert.ok(plain.includes('Help'));
  assert.ok(plain.includes('CONVERSATION'));
  assert.ok(plain.includes('SIDE PANEL'));

  const bounds = computeHelpBounds(100, 28);
  assert.equal(hitTestHelpOverlay(1, 1, bounds), 'outside');
  assert.equal(hitTestHelpOverlay(bounds.left1 + bounds.width - 3, bounds.top1, bounds), 'close');
  assert.equal(hitTestHelpOverlay(bounds.left1 + 5, bounds.top1 + 3, bounds), 'inside');
});

test('SettingsOverlay, InfoOverlay, and transient toast render cleanly and support click hit-testing', () => {
  const panelData = createDemoPanelData();
  const settingsOverlay = {kind: 'settings' as const, selectedIndex: 1, scroll: 0};
  const sFrame = renderAppFrame(makeProps({columns: 100, rows: 28, panelData, overlay: settingsOverlay}));
  assert.equal(sFrame.cursor, null);
  const sPlain = sFrame.lines.map(stripAnsi).join('\n');
  assert.ok(sPlain.includes('Settings'));
  assert.ok(sPlain.includes('Composer Shape'));
  assert.ok(sPlain.includes('[claude]'));

  const sBounds = computeOverlayBounds(100, 28, 'settings');
  assert.deepEqual(hitTestOverlay(sBounds.left1 + 4, sBounds.top1 + 1, 100, 28, settingsOverlay), {
    type: 'setting',
    index: 0,
  });
  assert.deepEqual(hitTestOverlay(sBounds.left1 + 4, sBounds.top1 + 2, 100, 28, settingsOverlay), {
    type: 'setting',
    index: 1,
  });
  assert.deepEqual(hitTestOverlay(1, 1, 100, 28, settingsOverlay), {type: 'outside'});
  assert.deepEqual(hitTestOverlay(sBounds.left1 + sBounds.width - 3, sBounds.top1, 100, 28, settingsOverlay), {
    type: 'close',
  });
  assert.equal(SETTING_ITEMS[0]!.cycle(DEFAULT_UI_CONFIG, 1).theme, 'light');

  const infoFrame = renderAppFrame(
    makeProps({
      columns: 100,
      rows: 24,
      overlay: {kind: 'info', title: 'Status', lines: ['Signed in · thread none'], scroll: 0},
    }),
  );
  assert.equal(infoFrame.cursor, null);
  assert.ok(infoFrame.lines.map(stripAnsi).join('\n').includes('Signed in · thread none'));

  const toastFrame = renderAppFrame(makeProps({columns: 80, rows: 24, toast: 'Theme: light'}));
  assert.ok(toastFrame.lines.map(stripAnsi).join('\n').includes('Theme: light'));
});
