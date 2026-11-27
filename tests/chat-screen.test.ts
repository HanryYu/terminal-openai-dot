import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {render} from 'ink-testing-library';
import stringWidth from 'string-width';
import {
  ChatScreen,
  chromeRowCount,
  composerTextWidth,
  composerViewport,
  messageLines,
  nextCursor,
  previousCursor,
  type ChatScreenProps,
} from '../src/chat-screen.js';
import {COMPOSER_SHAPES,DEFAULT_UI_CONFIG} from '../src/ui-config.js';
import type {Row} from '../src/state.js';

const rows = [
  {id: '1', kind: 'you', text: '你好 👨‍👩‍👧‍👦'},
  {id: '2', kind: 'you', text: 'second'},
  {id: '3', kind: 'assistant', text: 'reply '.repeat(60)},
];

function props(columns: number, rowsCount: number): ChatScreenProps {
  return {
    columns,
    rows: rowsCount,
    lines: messageLines(rows, Math.min(columns - 2, 100)),
    offset: 0,
    rowBudget: rowsCount - 5,
    input: '',
    inputCursor: 0,
    secret: false,
    busy: false,
    placeholder: 'Message Dot',
    status: 'Ready · view only',
    title: '● Dot · Main',
    pendingCount: 0,
  };
}

test('chat respects terminal width and keeps consecutive Dot messages distinct', () => {
  for (const width of [60, 80, 180]) {
    const p = props(width, 24);
    const result = render(React.createElement(ChatScreen, p));
    const frame = result.lastFrame()!;
    for (const line of frame.split('\n')) assert.ok(stringWidth(line) <= width, `${width}: ${line}`);
    assert.ok(frame.split('\n').length <= 23, `height exceeds reserved terminal rows`);
    assert.ok(frame.includes('Message Dot'));
    assert.ok(frame.includes('/help'));
    result.unmount();
  }
  const lines = messageLines(rows, 60);
  assert.equal(lines.filter(line => line.text === 'You').length, 1);
  assert.ok(lines.some(line => line.text.includes('second')));
  assert.ok(lines.some(line => line.text.includes('你好')));
});

test('each Dot message has a stable boundary across streaming revisions and narrow layouts', () => {
  const updates: Row[] = [
    {id: 'a', kind: 'assistant', text: '第一条回复。\n\n第二段。'},
    {id: 'b', kind: 'assistant', text: '- 第二条回复\n- 保留 Markdown'},
    {id: 'c', kind: 'assistant', text: '第三条回复。'},
  ];
  for (const width of [20, 58, 78, 100]) {
    const lines = messageLines(updates, width);
    assert.deepEqual(lines.filter(line => line.label).map(line => line.id), ['a/label', 'b/label', 'c/label']);
    for (const id of ['a', 'b', 'c']) {
      const label = lines.findIndex(line => line.id === `${id}/label`);
      const end = lines.findIndex(line => line.id === `${id}/end`);
      assert.ok(end > label);
      assert.equal(lines[end]!.text, '');
    }
    const revised = messageLines(updates.map(row => row.id === 'c' ? {...row, text: row.text + '正在继续输出。'} : row), width);
    assert.deepEqual(revised.filter(line => line.label).map(line => line.id), ['a/label', 'b/label', 'c/label']);
    for (const line of revised) assert.ok(stringWidth(line.text) <= width);
  }
});

test('all composer shapes stay within terminal bounds across narrow, standard and wide widths', () => {
  for (const shape of COMPOSER_SHAPES) {
    for (const width of [60, 80, 180]) {
      const uiConfig = {...DEFAULT_UI_CONFIG, composerShape: shape, symbolPreset: 'unicode' as const};
      const inner = Math.min(width - 2, 100);
      const input = '第一行\n第二行测试';
      const inputHeight = composerViewport(input, input.length, composerTextWidth(inner, shape), false).length;
      const p: ChatScreenProps = {
        ...props(width, 24),
        uiConfig,
        input,
        inputCursor: input.length,
        rowBudget: 24 - 1 - chromeRowCount(shape) - inputHeight,
        messageCount: 32,
        hasOlderHistory: true,
        tokenRate: 28.4,
      };
      const result = render(React.createElement(ChatScreen, p));
      const frame = result.lastFrame()!;
      for (const line of frame.split('\n')) {
        assert.ok(stringWidth(line) <= width, `${shape}@${width}: ${line}`);
      }
      assert.ok(frame.split('\n').length <= 23, `${shape}@${width}: height ${frame.split('\n').length}`);
      assert.ok(frame.includes('Dot'), `${shape}@${width}: missing Dot brand`);
      result.unmount();
    }
  }
});

test('hideThinkingBlock and hideToolActivity filter verbose rows while keeping failed tools and errors', () => {
  const mixed = [
    {id: '1', kind: 'you', text: 'check'},
    {id: '2', kind: 'summary', text: 'internal reasoning summary'},
    {id: '3', kind: 'tool', text: 'ls -la', status: 'done'},
    {id: '4', kind: 'tool', text: 'failing tool', status: 'failed'},
    {id: '5', kind: 'assistant', text: 'all set'},
    {id: '6', kind: 'error', text: 'network issue'},
  ];
  const hidden = messageLines(mixed, 80, {hideThinkingBlock: true, hideToolActivity: true});
  assert.ok(!hidden.some(l => l.text.includes('internal reasoning summary')));
  assert.ok(!hidden.some(l => l.text.includes('ls -la')));
  assert.ok(hidden.some(l => l.text.includes('failing tool')));
  assert.ok(hidden.some(l => l.text.includes('network issue')));
  assert.ok(hidden.some(l => l.text.includes('all set')));

  const shown = messageLines(mixed, 80, {hideThinkingBlock: false, hideToolActivity: false});
  assert.ok(shown.some(l => l.text.includes('internal reasoning summary')));
  assert.ok(shown.some(l => l.text.includes('ls -la')));
});

test('input viewport keeps caret near long multiline input, masks secrets and respects graphemes', () => {
  const input = '你好👨‍👩‍👧‍👦\nsecond\nthird\nfourth\nfifth';
  const cursor = nextCursor(input, nextCursor(input, 0));
  assert.equal(input.slice(previousCursor(input, cursor), cursor), '好');
  const viewport = composerViewport(input, cursor, 12, true);
  assert.ok(viewport.length <= 4);
  assert.ok(viewport.flat().some(cell => cell.cursor));
  assert.ok(!viewport.flat().some(cell => cell.text.includes('你')));
  const p = {...props(60, 24), input, inputCursor: cursor, secret: true, rowBudget: 16};
  const frame = render(React.createElement(ChatScreen, p)).lastFrame()!;
  assert.ok(!frame.includes('你好👨'));
  assert.ok(frame.includes('*'));
  assert.ok(frame.split('\n').length <= 23);
});

test('approval controls and requested context remain visible, and too-small terminals are explicit', () => {
  const p = {
    ...props(60, 24),
    rowBudget: 15,
    request: {method: 'item/commandExecution/requestApproval', params: {command: 'ls ./reports'}},
    pendingCount: 1,
  };
  const frame = render(React.createElement(ChatScreen, p)).lastFrame()!;
  assert.match(frame, /Run command\?/);
  assert.match(frame, /ls \.\/reports/);
  assert.match(frame, /\/details/);
  assert.match(frame, /\/allow/);
  assert.match(frame, /\/deny/);
  assert.ok(frame.split('\n').length <= 23);
  assert.match(render(React.createElement(ChatScreen, {...props(19, 7)})).lastFrame()!, /Terminal too small/);
});

test('unknown approvals retain an explicit review path without internal payload', () => {
  const p = {
    ...props(60, 24),
    rowBudget: 15,
    request: {method: 'vendor/private', params: {private: 'opaque'}},
    pendingCount: 1,
  };
  const frame = render(React.createElement(ChatScreen, p)).lastFrame()!;
  assert.match(frame, /Action requires review/);
  assert.match(frame, /\/details/);
  assert.doesNotMatch(frame, /vendor\/private|opaque/);
});

test('scroll offset and live token rate surface cleanly in the top rule chip', () => {
  const scrolled = render(React.createElement(ChatScreen, {...props(80, 24), offset: 12})).lastFrame()!;
  assert.match(scrolled, /12 lines/);
  assert.match(scrolled, /End/);

  const working = render(
    React.createElement(ChatScreen, {...props(80, 24), status: 'Working', tokenRate: 34.2, spinnerFrame: 2}),
  ).lastFrame()!;
  assert.match(working, /Working/);
  assert.match(working, /34t\/s/);

  const paragraphRows = [{id: 'p1', kind: 'assistant', text: '第一段。\n\n第二段。'}];
  const paraFrame = render(
    React.createElement(ChatScreen, {...props(80, 24), lines: messageLines(paragraphRows, 78)}),
  ).lastFrame()!;
  assert.match(paraFrame, /第一段。\n\s*\n\s*第二段。/);
});
