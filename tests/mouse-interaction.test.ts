import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {render} from 'ink-testing-library';
import stringWidth from 'string-width';
import {
  ChatScreen,
  chromeRowCount,
  composerCursorAt,
  hitTestChatScreen,
  messageLines,
} from '../src/chat-screen.js';
import {createDemoPanelData} from '../src/cloud-panel.js';
import {mouseWheel} from '../src/layout.js';
import {ScrollSmoother,isMouseSequence,parseMouseEvents} from '../src/mouse.js';
import {resolvePanelLayout} from '../src/side-panel.js';
import {DEFAULT_UI_CONFIG} from '../src/ui-config.js';

test('parseMouseEvents handles single clicks and batched trackpad wheel bursts', () => {
  const burst = '[<64;20;5M\x1b[<64;20;5M[<64;20;5M';
  assert.equal(isMouseSequence(burst), true);
  const events = parseMouseEvents(burst);
  assert.equal(events.length, 3);
  assert.ok(events.every(e => e.kind === 'wheel' && e.button === 'up' && e.col === 20 && e.row === 5));
  assert.equal(mouseWheel(burst), 9);

  const click = parseMouseEvents('[<0;12;23M[<0;12;23m');
  assert.equal(click.length, 2);
  assert.equal(click[0]?.kind, 'press');
  assert.equal(click[0]?.button, 'left');
  assert.equal(click[1]?.kind, 'release');
  assert.equal(isMouseSequence('hello'), false);
});

test('ScrollSmoother starts gentle, accelerates smoothly on rapid bursts, and resets on reversal', () => {
  const smoother = new ScrollSmoother();
  assert.equal(smoother.step(1, 1000), 1);
  assert.equal(smoother.step(1, 1040), 1);
  assert.equal(smoother.step(1, 1080), 2);
  assert.equal(smoother.step(1, 1120), 2);
  assert.equal(smoother.step(1, 1160), 3);
  assert.equal(smoother.step(1, 1200), 3);
  assert.equal(smoother.step(1, 1240), 3);
  assert.equal(smoother.step(1, 1280), 5);
  assert.equal(smoother.step(-1, 1300), -1);
  assert.equal(smoother.step(-1, 2000), -1);
});

test('composerCursorAt maps click columns accurately across CJK, emoji, and multiline input', () => {
  const input = '你好世界\nAB👨‍👩‍👧‍👦C';
  assert.equal(composerCursorAt(input, 0, 20, false, 0, 0), 0);
  assert.equal(composerCursorAt(input, 0, 20, false, 0, 2), 1);
  assert.equal(composerCursorAt(input, 0, 20, false, 0, 4), 2);
  const row1Start = '你好世界\n'.length;
  assert.equal(composerCursorAt(input, 0, 20, false, 1, 0), row1Start);
  assert.equal(composerCursorAt(input, 0, 20, false, 1, 2), row1Start + 2);
  assert.equal(composerCursorAt(input, 0, 20, false, 1, 4), row1Start + 2 + '👨‍👩‍👧‍👦'.length);
});

test('hitTestChatScreen locates side panel tabs, items, footer, approval buttons, chip, status bar and composer', () => {
  const panelData = createDemoPanelData();
  const cols = 130;
  const rows = 24;
  const uiConfig = {...DEFAULT_UI_CONFIG, symbolPreset: 'unicode' as const, panel: 'auto' as const, panelTab: 'overview' as const};
  const layout = resolvePanelLayout(cols, uiConfig.panel, true);
  const chatBoxWidth = Math.min(layout.chatColumns, 102);
  const rowBudget = rows - 1 - chromeRowCount(uiConfig.composerShape) - 1;
  const baseCtx = {
    columns: cols,
    rows,
    rowBudget,
    input: '你好',
    inputCursor: 2,
    secret: false,
    offset: 0,
    hasRequest: false,
    uiConfig,
    panelData,
    panelScroll: 0,
  };

  // Click 'Routines' tab in split panel (row 2 is 1-based tab bar, starts after '│ All  ')
  const tabHit = hitTestChatScreen(chatBoxWidth + 1 + 2 + 5, 2, baseCtx);
  assert.deepEqual(tabHit, {zone: 'panel', hit: {type: 'tab', tab: 'routines'}});

  // Click first computer item (row 5 = 0-based localRow 4 -> item index 1 after COMPUTERS section header)
  const itemHit = hitTestChatScreen(chatBoxWidth + 1 + 5, 5, baseCtx);
  assert.equal(itemHit.zone, 'panel');
  if (itemHit.zone === 'panel') {
    assert.equal(itemHit.hit.type, 'item');
    if (itemHit.hit.type === 'item') assert.equal(itemHit.hit.itemId, 'computer:env-local');
  }

  // Click Refresh and Hide on panel footer (row 23)
  assert.deepEqual(hitTestChatScreen(chatBoxWidth + 1 + 3, 23, baseCtx), {zone: 'panel', hit: {type: 'refresh'}});
  assert.deepEqual(hitTestChatScreen(chatBoxWidth + layout.panelWidth - 3, 23, baseCtx), {zone: 'panel', hit: {type: 'close'}});

  // Click composer row (row 21 in claude shape: rowBudget=19, topRule=20, input=21, bottomRule=22, status=23)
  const compHit = hitTestChatScreen(2 + 2 + 2, 21, baseCtx);
  assert.deepEqual(compHit, {zone: 'composer', cursorIndex: 1});

  // Click /help and Panel on status row (row 23)
  const inner = chatBoxWidth - 2;
  assert.deepEqual(hitTestChatScreen(2 + inner - 2, 23, baseCtx), {zone: 'status', action: 'help'});
  assert.deepEqual(hitTestChatScreen(2 + inner - 10, 23, baseCtx), {zone: 'status', action: 'panel'});

  // Click scrolled top-rule chip (row 20)
  assert.deepEqual(hitTestChatScreen(2 + inner - 5, 20, {...baseCtx, offset: 8}), {zone: 'chip'});

  // Click approval controls when request is active
  const approvalBudget = rows - 1 - chromeRowCount(uiConfig.composerShape) - 1 - 4;
  const approvalCtx = {...baseCtx, rowBudget: approvalBudget, hasRequest: true};
  assert.deepEqual(hitTestChatScreen(2 + 4, approvalBudget + 4, approvalCtx), {zone: 'approval', action: 'details'});
  assert.deepEqual(hitTestChatScreen(2 + 15, approvalBudget + 4, approvalCtx), {zone: 'approval', action: 'allow'});
  assert.deepEqual(hitTestChatScreen(2 + 24, approvalBudget + 4, approvalCtx), {zone: 'approval', action: 'deny'});
});

test('scrollable side panel with active selection and scrollbar renders cleanly within bounds', () => {
  const base = createDemoPanelData();
  const manyRoutines = Array.from({length: 25}, (_, i) => ({
    id: `r-${i}`,
    title: `自动化任务 ${i + 1}`,
    enabled: i < 10,
    schedule: 'Daily 09:00',
    nextRunAt: new Date(Date.now() + (i + 1) * 3600_000).toISOString(),
  }));
  const panelData = {...base, routines: manyRoutines};
  const uiConfig = {...DEFAULT_UI_CONFIG, symbolPreset: 'unicode' as const, panel: 'auto' as const, panelTab: 'routines' as const};
  const cols = 130;
  const rowsCount = 24;
  const layout = resolvePanelLayout(cols, uiConfig.panel, true);
  const inner = Math.min(layout.chatColumns - 2, 100);
  const res = render(
    React.createElement(ChatScreen, {
      columns: cols,
      rows: rowsCount,
      lines: messageLines([{id: '1', kind: 'you', text: '测试'}], inner),
      offset: 0,
      rowBudget: rowsCount - 1 - chromeRowCount(uiConfig.composerShape) - 1,
      input: '',
      inputCursor: 0,
      secret: false,
      busy: false,
      placeholder: 'Message Dot',
      status: 'Ready',
      title: '● Dot · Demo',
      pendingCount: 0,
      uiConfig,
      panelData,
      panelScroll: 4,
      panelSelectedId: 'routine:r-5',
      panelFocused: true,
    }),
  );
  const frame = res.lastFrame()!;
  for (const line of frame.split('\n')) {
    assert.ok(stringWidth(line) <= cols, `overflow (${stringWidth(line)}): ${line}`);
  }
  assert.ok(frame.split('\n').length <= rowsCount - 1);
  assert.ok(frame.includes('自动化任务 6'));
  assert.ok(frame.includes('┃') || frame.includes('│'));
  assert.ok(frame.includes('Refresh'));
  res.unmount();
});
