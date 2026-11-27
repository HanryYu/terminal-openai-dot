import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {render} from 'ink-testing-library';
import stringWidth from 'string-width';
import {createDemoPanelData,formatRelativeTime,loadDotPanelData} from '../src/cloud-panel.js';
import {ChatScreen,chromeRowCount,messageLines,type ChatScreenProps} from '../src/chat-screen.js';
import {resolvePanelLayout} from '../src/side-panel.js';
import {DEFAULT_UI_CONFIG,PANEL_TABS} from '../src/ui-config.js';

function fakeBackend() {
  return {
    accountRead: async () => ({
      workspaceRouting: {backendOrigin: 'https://chatgpt.com/', chatgptAccountId: 'acct-1'},
    }),
    rpc: {
      request: async (method: string) => {
        if (method === 'getAuthStatus') return {authMethod: 'chatgpt', authToken: 'tok-opaque'};
        throw new Error(`unexpected ${method}`);
      },
    },
  } as any;
}

test('loadDotPanelData parses profile, computers, routines, channels and plugins and tolerates partial 404s', async () => {
  const fetcher: typeof fetch = async input => {
    const url = String(input);
    const ok = (body: unknown) =>
      new Response(JSON.stringify(body), {status: 200, headers: {'content-type': 'application/json'}});
    if (url.endsWith('/backend-api/tbo/dot-1~abc')) {
      return ok({display_name: 'Demo Dot\x1b[31m', status: 'active', is_paused: false, last_check_in_at: '2026-11-26T20:00:00Z'});
    }
    if (url.includes('/computers')) {
      return ok({
        computers: [
          {environment_id: 'c1', display_name: 'Cloud', kind: 'openai_cloud', is_attached: false},
          {environment_id: 'c2', display_name: 'Mac Mini', kind: 'user', status: 'connected', is_attached: false},
          {environment_id: 'c3', display_name: 'Studio', kind: 'user', status: 'offline', is_attached: true},
        ],
      });
    }
    if (url.endsWith('/backend-api/automations')) {
      return ok({
        items: [
          {id: 'a1', aeon_id: 'dot-1~abc', title: 'Paused job', is_enabled: false},
          {id: 'a2', aeon_id: 'dot-1~abc', title: '日报', is_enabled: true, next_run_times: ['2026-11-27T01:00:00Z']},
          {id: 'a3', aeon_id: 'other-dot', title: 'Other dot job', is_enabled: true},
        ],
      });
    }
    if (url.endsWith('/backend-api/ps/plugins/installed')) {
      return ok({
        plugins: [
          {id: 'p1', name: 'Linear', enabled: false},
          {id: 'p2', name: 'GitHub', enabled: true},
        ],
      });
    }
    if (url.includes('/channels/slack')) return ok({connection: {id: 's1'}, workspaces: [{id: 'w1'}, {id: 'w2'}]});
    if (url.includes('/channels/phone')) return new Response('not found', {status: 404});
    if (url.includes('/threads')) return ok({items: []});
    return new Response('not found', {status: 404});
  };

  const data = await loadDotPanelData(fakeBackend(), {
    dotId: 'dot-1~abc',
    rootThreadId: 'thr-1',
    fetch: fetcher,
  });

  assert.equal(data.profile?.name, 'Demo Dot');
  assert.equal(data.profile?.paused, false);
  assert.equal(data.computers.length, 3);
  assert.equal(data.computers[0]?.name, 'Studio');
  assert.equal(data.computers[0]?.attached, true);
  assert.equal(data.computers[1]?.name, 'Mac Mini');

  assert.equal(data.routines.length, 2);
  assert.equal(data.routines[0]?.title, '日报');
  assert.equal(data.routines[0]?.enabled, true);
  assert.equal(data.routines[1]?.title, 'Paused job');

  assert.equal(data.plugins.length, 2);
  assert.equal(data.plugins[0]?.name, 'GitHub');
  assert.equal(data.channels?.slackConnected, true);
  assert.equal(data.channels?.slackWorkspaces, 2);
  assert.equal(data.channels?.phoneBound, false);
});

test('resolvePanelLayout switches cleanly between split, drawer, and hidden modes', () => {
  assert.equal(resolvePanelLayout(140, 'auto', true).mode, 'split');
  assert.equal(resolvePanelLayout(80, 'auto', true).mode, 'split');
  assert.equal(resolvePanelLayout(60, 'auto', true).mode, 'hidden');
  assert.equal(resolvePanelLayout(60, 'on', true).mode, 'drawer');
  assert.equal(resolvePanelLayout(140, 'off', true).mode, 'hidden');
  assert.equal(resolvePanelLayout(140, 'auto', false).mode, 'hidden');

  const split80 = resolvePanelLayout(80, 'auto', true);
  assert.equal(split80.mode, 'split');
  assert.ok(split80.chatColumns + split80.panelWidth <= 80);

  const split104 = resolvePanelLayout(104, 'auto', true);
  assert.equal(split104.mode, 'split');
  assert.ok(split104.chatColumns + split104.panelWidth <= 104);
});

test('split and drawer side panels stay within terminal dimensions across all tabs', () => {
  const demoPanel = createDemoPanelData();
  const rows = [
    {id: '1', kind: 'you', text: '请同步一下今天状态'},
    {id: '2', kind: 'assistant', text: '已完成整理。\n\n1. **电脑**：状态正常\n2. **任务**：`每日进展汇总` 将于 3 小时后运行'},
  ];

  for (const [cols, height, visibility] of [
    [140, 28, 'auto'],
    [104, 24, 'auto'],
    [180, 40, 'auto'],
    [80, 24, 'on'],
    [60, 24, 'on'],
  ] as const) {
    for (const tab of PANEL_TABS) {
      const uiConfig = {...DEFAULT_UI_CONFIG, symbolPreset: 'unicode' as const, panel: visibility, panelTab: tab};
      const layout = resolvePanelLayout(cols, visibility, true);
      const chatInner = Math.max(1, Math.min(layout.chatColumns - 2, 100));
      const p: ChatScreenProps = {
        columns: cols,
        rows: height,
        lines: messageLines(rows, chatInner),
        offset: 0,
        rowBudget: height - 1 - chromeRowCount(uiConfig.composerShape) - 1,
        input: '',
        inputCursor: 0,
        secret: false,
        busy: false,
        placeholder: 'Message Dot',
        status: 'Ready',
        title: '● Dot · Demo',
        pendingCount: 0,
        uiConfig,
        panelData: demoPanel,
        messageCount: 2,
      };
      const res = render(React.createElement(ChatScreen, p));
      const frame = res.lastFrame()!;
      for (const line of frame.split('\n')) {
        assert.ok(stringWidth(line) <= cols, `${cols}x${height} ${tab} overflow (${stringWidth(line)}): ${line}`);
      }
      assert.ok(frame.split('\n').length <= height - 1, `${cols}x${height} ${tab} height ${frame.split('\n').length}`);
      assert.ok(frame.includes('Dot · Demo'), `${cols}x${height} ${tab}: missing panel header`);
      res.unmount();
    }
  }
});

test('formatRelativeTime formats past and future timestamps concisely', () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  assert.equal(formatRelativeTime('2026-11-26T11:55:00Z', now), '5m ago');
  assert.equal(formatRelativeTime('2026-11-26T15:00:00Z', now), 'in 3h');
  assert.equal(formatRelativeTime('2026-11-28T12:00:00Z', now), 'in 2d');
  assert.equal(formatRelativeTime(undefined, now), '');
});
