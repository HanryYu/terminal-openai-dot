import test from 'node:test';
import assert from 'node:assert/strict';
import {MessageNotifications} from '../src/message-notifications.js';
import {mergeRoomRows, roomRows} from '../src/main-history-view.js';
import type {Row} from '../src/state.js';

const reply = (id: string, text = 'reply'): Row => ({id, kind: 'assistant', text});

test('background replies alert once across events, catch-up, revisions and loaded history', () => {
  const output: string[] = [];
  let now = 10000;
  const alerts = new MessageNotifications({write: s => output.push(s), tty: true, env: {}, now: () => now});
  const senders = {selfAccountUserId: 'self', assistantAccountUserIds: ['dot']};
  const wire = (id: string, account_user_id: string, text: string) => ({id, role: 'user', account_user_id, content: {text}});
  let view = {status: 'Ready', rows: roomRows([wire('old', 'dot', 'old reply')], senders)};
  alerts.seed(view.rows);
  alerts.setFocused(false);
  view = mergeRoomRows(view, [wire('own', 'self', 'my message'), wire('new', 'dot', 'new reply')], senders);
  alerts.observe(view.rows);
  alerts.observe(mergeRoomRows(view, [wire('new', 'dot', 'revised reply')], senders).rows);
  assert.equal(output.length, 1);
  assert.ok(output[0]!.startsWith('\x07\x1b]9;'));
  assert.doesNotMatch(output[0]!, /old reply|my message|new reply|revised reply/);
  now += 5000;
  alerts.seed([reply('older-page')]);
  alerts.observe([...view.rows, reply('older-page')]);
  assert.equal(output.length, 1);
  alerts.observe([...view.rows, reply('missed-during-disconnect')]);
  assert.equal(output.length, 2);
});

test('focused and disabled notifications do not replay after blur; empty streaming rows can become visible', () => {
  const output: string[] = [];
  const alerts = new MessageNotifications({write: s => output.push(s), tty: true, env: {}});
  alerts.setFocused(true); alerts.observe([reply('read')]);
  alerts.setEnabled(false); alerts.setFocused(false); alerts.observe([reply('disabled')]);
  alerts.setEnabled(true); alerts.observe([reply('read'), reply('disabled'), reply('empty', '')]);
  assert.equal(output.length, 0);
  alerts.observe([reply('empty', 'first text')]); assert.equal(output.length, 1);
});

test('Rex attention clears on return; bursts are throttled and no escapes are written to pipes', () => {
  const output: string[] = [];
  let now = 10000;
  const alerts = new MessageNotifications({write: s => output.push(s), tty: true, env: {REX_BLOCK: 'block:test'}, now: () => now});
  alerts.setFocused(false); alerts.observe([reply('a')]); alerts.observe([reply('b')]);
  assert.equal(output.length, 1); assert.match(output[0]!, /7501;state=done:id=dot-message/);
  alerts.setFocused(true); assert.match(output[1]!, /7501;state=clear:id=dot-message/);
  now += 3000; alerts.setFocused(false); alerts.observe([reply('b')]); assert.equal(output.length, 2);
  alerts.observe([reply('c')]); assert.equal(output.length, 3);
  const pipe = new MessageNotifications({write: s => {throw Error(`Unexpected pipe output ${s.length}`)}, tty: false});
  pipe.observe([reply('x')]); pipe.test(); pipe.acknowledge();
});
