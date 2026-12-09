#!/usr/bin/env node
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {Ajv} from 'ajv';
import {DotBackend} from './backend.js';
import {
  chromeRowCount,
  composerTextWidth,
  composerViewport,
  messageLines,
  nextCursor,
  previousCursor,
  type DisplayLine,
} from './chat-screen.js';
import {CloudEvents} from './cloud-events.js';
import {loadMainHistoryPage,loadMainHistorySenders} from './cloud-history.js';
import {CloudLive} from './cloud-live.js';
import {CloudMainSender,CloudSendOutcomeUnknownError as SendOutcomeUnknownError} from './cloud-main-send.js';
import {createDemoPanelData,EMPTY_PANEL_DATA,loadDotPanelData,type DotPanelData} from './cloud-panel.js';
import {CloudRpc} from './cloud-rpc.js';
import {anchorOffset,scrollOffset} from './layout.js';
import {MainHistorySync} from './main-history-sync.js';
import {MessageNotifications} from './message-notifications.js';
import {mergeRoomRows,roomRows,type RoomSenderContext} from './main-history-view.js';
import {AppServerRpc} from './rpc.js';
import {RexPanelManager} from './rex-panel.js';
import {
  clearBlockResumeState,
  loadBlockResumeState,
  pruneOldResumeStates,
  removeRexResumeConfig,
  REX_RESUME_TRUST_SNIPPET,
  resolveResumeProgram,
  RexResumeReporter,
  saveBlockResumeState,
  setupRexResumeConfig,
  type MainResumeState,
} from './rex-resume.js';
import {selectedDotUrl} from './settings.js';
import {
  buildPanelRows,
  maxPanelScroll,
  panelListHeight,
  resolvePanelLayout,
  selectableRowIndices,
  type PanelRow,
} from './side-panel.js';
import {
  approvalResponse,
  hydrateTurns,
  ingest,
  initialView,
  prependHistory,
  putRow,
  safeText,
  validateAnswer,
  type View,
} from './state.js';
import {resolveSymbols} from './symbols.js';
import {resolveTheme} from './theme.js';
import {SlideAnimator} from './tui/animation.js';
import {
  SETTING_ITEMS,
  computeOverlayBounds,
  type OverlayState,
} from './tui/overlays.js';
import type {InputEvent,KeyEvent} from './tui/input.js';
import type {RenderedFrame} from './tui/renderer.js';
import {TerminalDriver,type ProgressState} from './tui/terminal.js';
import {renderAppFrame} from './tui/widgets.js';
import {
  COMPOSER_SHAPES,
  PANEL_TABS,
  PANEL_VISIBILITIES,
  SYMBOL_PRESETS,
  THEMES,
  loadUiConfig,
  saveUiConfig,
  type ComposerShape,
  type PanelTab,
  type PanelVisibility,
  type SymbolPreset,
  type ThemeName,
  type UiConfig,
} from './ui-config.js';

const args = process.argv.slice(2);
const option = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const demo = args.includes('--demo');
const demoMock = demo && args.includes('--mock');
const rawDemoLang = option('--lang') ?? process.env.DOT_TUI_MOCK_LANG;
const demoLang: 'en' | 'zh' = rawDemoLang === 'en' ? 'en' : 'zh';
if (args.includes('--help')) {
  console.log(
    'openai-dot [--dot URL] [--demo [--mock] [--lang en|zh]] [--local] [--binary PATH] [--no-rex-panel] [--service NAME] [--resume THREAD_ID] [--setup-rex-resume] [--remove-rex-resume] [--rex-resume-rule]\n\nopenai-dot --demo                   Offline interaction preview\nopenai-dot --demo --mock            Offline preview preloaded with mock Markdown and panel data (zh)\nopenai-dot --demo --mock --lang en  Offline preview with English mock Markdown and panel data\nopenai-dot --setup-rex-resume       Configure Rex init.lua trust rule and reload Rex for auto-recovery\nopenai-dot --remove-rex-resume      Remove the managed Rex init.lua trust rule and reload Rex\nopenai-dot --rex-resume-rule        Print Rex init.lua trust rule for automatic server reload recovery\nopenai-dot                          Open your cloud Dot main conversation\n\nRex opens a native 2:1 chat/workspace split. --no-rex-panel uses the embedded keyboard panel.\n/help in the composer lists commands. /settings opens interactive TUI settings. Credentials stay with the app-server.',
  );
  process.exit(0);
}
if (args.includes('--rex-resume-rule')) {
  process.stdout.write(REX_RESUME_TRUST_SNIPPET);
  process.exit(0);
}
if (args.includes('--setup-rex-resume')) {
  try {
    const result = setupRexResumeConfig({ifRexOnly: args.includes('--if-rex')});
    if (result.status !== 'skipped') {
      const action =
        result.status === 'installed'
          ? 'Configured Rex resume rule in'
          : result.status === 'updated'
            ? 'Updated Rex resume rule in'
            : result.status === 'existing'
              ? 'Existing custom Rex resume rule found in'
              : 'Rex resume rule already up to date in';
      console.log(`${action} ${result.configPath}${result.reloaded ? ' (Rex config reloaded)' : ''}`);
    }
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
if (args.includes('--remove-rex-resume')) {
  try {
    const result = removeRexResumeConfig();
    if (result.status === 'removed') {
      console.log(`Removed Rex resume rule from ${result.configPath}${result.reloaded ? ' (Rex config reloaded)' : ''}`);
    }
    process.exit(0);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
const resumeReporter = new RexResumeReporter();
const resumeProgram = resolveResumeProgram();
pruneOldResumeStates();
const localMode = args.includes('--local');
const rexPanelEnabled = !!process.env.REX_BLOCK && !!process.stdout.isTTY && !localMode && !args.includes('--no-rex-panel');
const authBackend = demo
  ? null
  : new DotBackend(new AppServerRpc({binary: option('--binary') ?? process.env.DOT_CODEX_BINARY ?? 'codex'}));
const cloudRpc = demo || localMode ? null : new CloudRpc(authBackend!, {targetUrl: selectedDotUrl(args)});
const backend = demo ? null : cloudRpc ? new DotBackend(cloudRpc, {preserveThreadSettings: true}) : authBackend;

function initialDemoView(): View {
  if (!demoMock) return initialView;
  if (demoLang === 'en') {
    return {
      status: 'Ready',
      rows: [
        {
          id: 'mock-1',
          kind: 'you',
          text: "Summarize today's TUI refactor and list the next steps.",
        },
        {
          id: 'mock-2',
          kind: 'assistant',
          text: [
            '## Refactor Summary',
            'Shipped a differential ANSI engine for `terminal-openai-dot` with IME cursor anchoring. See [architecture notes](https://github.com/openai/codex).',
            '',
            '| Module | Status | Metric |',
            '| :--- | :---: | ---: |',
            '| Diff line renderer | **Shipped** | `0.45ms/frame` |',
            '| Right workspace panel | **Open by default** | `210ms slide` |',
            '| Markdown renderer | **Upgraded** | tables / links / code |',
            '',
            '### Next Steps',
            '- [x] Anchor hardware cursor in composer for IME & bracketed paste',
            '- [x] Move `/help` and `/settings` into dismissible floating overlays',
            '- [ ] Observe reconnect catch-up on long live Dot conversations',
            '',
            '> **Tip**: Press `Ctrl+B` to toggle the side panel, or run `/settings` to switch themes live.',
            '```ts',
            '// Launch offline English mock preview',
            'export const cmd = "openai-dot --demo --mock --lang en";',
            '```',
          ].join('\n'),
        },
      ],
    };
  }
  return {
    status: 'Ready',
    rows: [
      {
        id: 'mock-1',
        kind: 'you',
        text: '请整理今天的终端重构进展，并给出下一步清单。',
      },
      {
        id: 'mock-2',
        kind: 'assistant',
        text: [
          '## 今日进展概览',
          '已完成 `terminal-openai-dot` 的差量 ANSI 引擎重构，中文 IME 光标已直接锚定在输入框内，详见 [架构说明](https://github.com/openai/codex)。',
          '',
          '| 模块 | 状态 | 指标 |',
          '| :--- | :---: | ---: |',
          '| 差量行渲染器 | **已上线** | `0.45ms/帧` |',
          '| 右侧工作面板 | **默认展开** | `210ms 滑入` |',
          '| Markdown 渲染 | **已升级** | 表格 / 链接 / 代码 |',
          '',
          '### 下一步清单',
          '- [x] 修复 macOS 中文输入法候选框落点与 Bracketed Paste',
          '- [x] 将 `/help` 与 `/settings` 拆分为独立可关闭浮层',
          '- [ ] 继续观察真实主对话长会话的断线补拉表现',
          '',
          '> **提示**：按 `Ctrl+B` 平滑收起或展开右侧面板，按 `/settings` 实时切换主题与输入框形状。',
          '```ts',
          '// 启动离线 Mock 预览',
          'export const cmd = "openai-dot --demo --mock";',
          '```',
        ].join('\n'),
      },
    ],
  };
}

class DotTuiApp {
  private readonly driver = new TerminalDriver();
  private readonly notifications = new MessageNotifications();
  private readonly rexBlock = process.env.REX_BLOCK;
  private readonly restoredState: MainResumeState | undefined = (() => {
    const saved = loadBlockResumeState(process.env.REX_BLOCK);
    return saved?.kind === 'main' ? saved : undefined;
  })();
  private nativePanelMode = rexPanelEnabled;
  private rexPanel: RexPanelManager | null = null;
  private size = this.driver.size();
  private uiConfig: UiConfig = loadUiConfig();
  private desiredPanelOpen = this.restoredState ? this.restoredState.panelOpen : this.uiConfig.panel !== 'off';
  private view: View = initialDemoView();
  private input = '';
  private inputCursor = 0;
  private busy = false;
  private ready = demo;
  private account = demo ? 'Offline demo' : 'Connecting';
  private model: string | undefined;
  private pending: any[] = [];
  private list: any[] = [];
  private cursor: string | null = null;
  private historyCursor: string | null = null;
  private link: string | undefined;
  private offset = 0;
  private spinnerFrame = 0;
  private tokenRate: number | undefined;
  private loadingOlder = false;
  private panelData: DotPanelData | undefined = demo
    ? createDemoPanelData(demoLang)
    : cloudRpc
      ? {...EMPTY_PANEL_DATA, loading: true}
      : undefined;
  private panelScroll = 0;
  private panelSelectedId: string | undefined;
  private focus: 'chat' | 'panel' = 'chat';
  private overlay: OverlayState | null = null;
  private toast: string | undefined;
  private panelAnimator = new SlideAnimator(
    resolvePanelLayout(this.size.columns, this.uiConfig.panel, !!this.panelData).mode !== 'hidden',
  );

  private alive = true;
  private lock = false;
  private mainCursor: string | null = null;
  private mainSenders: RoomSenderContext | undefined;
  private mainSender: CloudMainSender | null = null;
  private mainCanSend = false;
  private sendUnknown = false;
  private mainActivity = 'Unknown';
  private loadingHistory = false;
  private failedCursor: string | null = null;
  private historyAnchor = false;
  private streamMetrics: {startMs: number; chars: number} | null = null;
  private previousViewport: {lines: string[]; height: number} = {lines: [], height: 0};
  private cachedLinesKey = '';
  private cachedLines: DisplayLine[] = [];

  private spinnerTimer: ReturnType<typeof setInterval> | null = null;
  private panelTimer: ReturnType<typeof setInterval> | null = null;
  private panelAnimTimer: ReturnType<typeof setInterval> | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private roomCleanup: (() => void) | null = null;
  private roomSyncRequest: (() => void) | null = null;

  private readonly reportResume = () => {
    if (!this.alive) return;
    resumeReporter.report([resumeProgram], process.cwd());
  };

  private persistResumeState(panelChanged = true): void {
    if (!this.rexBlock) return;
    let panelOpen = this.desiredPanelOpen;
    let panelBlockId = panelOpen ? (this.rexPanel?.paneId ?? this.restoredState?.panelBlockId) : undefined;
    if (!panelChanged) {
      const existing = loadBlockResumeState(this.rexBlock);
      if (existing?.kind === 'main' && !existing.panelOpen && !existing.panelBlockId) {
        panelOpen = false;
        panelBlockId = undefined;
        this.desiredPanelOpen = false;
      }
    }
    saveBlockResumeState({
      kind: 'main',
      blockId: this.rexBlock,
      panelOpen,
      panelBlockId,
      threadId: this.view.threadId,
      isMainThread: this.view.threadId ? this.isMain() : undefined,
      updatedAt: Date.now(),
    });
  }

  start(): void {
    this.notifications.setEnabled(this.uiConfig.notifications);
    this.driver.start({
      render: size => {
        this.size = size;
        return this.renderFrame();
      },
      onInput: ev => this.handleInputEvent(ev),
      onFocus: ev => this.notifications.setFocused(ev.focused),
      onResize: size => {
        this.size = size;
        this.stopPanelAnimation();
        const shouldOpen = resolvePanelLayout(size.columns, this.uiConfig.panel, !!this.panelData).mode !== 'hidden';
        this.panelAnimator.snap(shouldOpen);
        this.reconcileViewport();
      },
    });
    this.reportResume();
    this.persistResumeState();
    process.on('SIGCONT', this.reportResume);

    process.once('SIGINT', () => this.shutdown('user'));
    process.once('SIGTERM', () => this.shutdown('signal'));
    process.once('SIGHUP', () => this.shutdown('signal'));
    if (process.stdin.isTTY) {
      process.stdin.once('end', () => this.shutdown('signal'));
      process.stdin.once('close', () => this.shutdown('signal'));
    }

    if (!demo && backend) {
      this.connectBackend();
    } else if (demo && this.nativePanelMode) {
      void this.setNativePanelVisible(this.desiredPanelOpen);
    }
  }

  private async setNativePanelVisible(visible: boolean, focus = false): Promise<void> {
    if (!this.nativePanelMode || !this.alive) return;
    this.desiredPanelOpen = visible;
    this.rexPanel ??= new RexPanelManager({
      dotUrl: selectedDotUrl(args) ?? (cloudRpc?.primary?.primaryTboId ? `https://chatgpt.com/dots/${cloudRpc.primary.primaryTboId}` : undefined),
      demo,
      lang: demoLang,
      initialPanelBlock: this.restoredState?.panelOpen ? this.restoredState.panelBlockId : undefined,
      onPaneChange: paneId => {
        if (paneId) this.desiredPanelOpen = true;
        this.persistResumeState();
      },
    });
    if (!visible) {
      await this.rexPanel.close();
      this.persistResumeState();
      return;
    }
    const result = await this.rexPanel.open();
    if (!this.alive) return;
    if (!result.opened && result.reason?.includes('outcome is unknown')) {
      this.showToast('Panel creation unconfirmed. Check Rex panes before reopening.');
    } else if (!result.opened) {
      this.nativePanelMode = false;
      this.startPanelSync();
      this.showToast('Rex split unavailable. Using keyboard panel.');
    } else if (focus) {
      await this.rexPanel.focus();
    }
    this.persistResumeState();
    this.onStateChanged(true);
  }

  private stopPanelAnimation(): void {
    if (this.panelAnimTimer) {
      clearInterval(this.panelAnimTimer);
      this.panelAnimTimer = null;
    }
  }

  private setPanelVisibility(next: PanelVisibility): void {
    if (this.nativePanelMode) {
      this.uiConfig = {...this.uiConfig, panel: next};
      saveUiConfig(this.uiConfig);
      void this.setNativePanelVisible(next !== 'off');
      return;
    }
    const targetOpen = resolvePanelLayout(this.size.columns, next, !!this.panelData).mode !== 'hidden';
    if (!targetOpen) this.focus = 'chat';
    this.uiConfig = {...this.uiConfig, panel: next};
    saveUiConfig(this.uiConfig);
    this.panelAnimator.animateTo(targetOpen);
    this.stopPanelAnimation();
    if (this.panelAnimator.isAnimating()) {
      this.panelAnimTimer = setInterval(() => {
        if (!this.alive) {
          this.stopPanelAnimation();
          return;
        }
        const stillGoing = this.panelAnimator.isAnimating();
        this.cachedLinesKey = '';
        this.driver.requestRender(true);
        if (!stillGoing) this.stopPanelAnimation();
      }, 16);
    }
    this.onStateChanged(true);
  }

  private showToast(text: string, durationMs = 2500): void {
    this.toast = safeText(text);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.toast = undefined;
      if (this.alive) this.driver.requestRender();
    }, durationMs);
    this.driver.requestRender(true);
  }

  private openInfoOverlay(title: string, body: string): void {
    this.overlay = {
      kind: 'info',
      title,
      lines: safeText(body).split('\n'),
      scroll: 0,
    };
    this.driver.requestRender(true);
  }

  private shutdown(reason: 'user' | 'signal' = 'user'): void {
    if (!this.alive) return;
    this.alive = false;
    process.off('SIGCONT', this.reportResume);
    if (this.spinnerTimer) clearInterval(this.spinnerTimer);
    if (this.panelTimer) clearInterval(this.panelTimer);
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.stopPanelAnimation();
    this.roomCleanup?.();
    this.roomCleanup = null;
    this.notifications.acknowledge();
    if (reason === 'user') {
      resumeReporter.clear();
      clearBlockResumeState(this.rexBlock);
      clearBlockResumeState(this.rexPanel?.paneId);
    }
    try {
      backend?.close();
    } catch {
      // Ignore close errors during shutdown.
    }
    this.driver.stop();
    if (reason === 'user') {
      void Promise.resolve(this.rexPanel?.close()).catch(() => {}).finally(() => process.exit(0));
      return;
    }
    process.exit(0);
  }

  private isMain(): boolean {
    return !!cloudRpc?.primary?.messagingRoomId && this.view.threadId === cloudRpc.primary.rootThreadId;
  }

  private currentActivity(): string {
    return this.isMain() && this.view.status === 'Ready' && this.mainActivity === 'Working'
      ? 'Working'
      : this.view.status;
  }

  private add(kind: string, text: string): void {
    this.view = putRow(this.view, {id: randomUUID(), kind, text: safeText(text)});
    this.onStateChanged();
  }

  private updateUi(patch: Partial<UiConfig>): void {
    this.uiConfig = {...this.uiConfig, ...patch};
    this.notifications.setEnabled(this.uiConfig.notifications);
    saveUiConfig(this.uiConfig);
    this.onStateChanged(true);
  }

  private trackDelta(delta: unknown): void {
    const text = typeof delta === 'string' ? delta : '';
    if (!text) return;
    const now = Date.now();
    if (!this.streamMetrics) {
      this.streamMetrics = {startMs: now, chars: text.length};
    } else {
      this.streamMetrics.chars += text.length;
    }
    const elapsedSec = Math.max(0.25, (now - this.streamMetrics.startMs) / 1000);
    this.tokenRate = this.streamMetrics.chars / 4 / elapsedSec;
  }

  private computeMetrics() {
    const req = this.pending[0];
    const secret = !!req?.params?.questions?.some((q: any) => q.isSecret);
    const symbols = resolveSymbols(this.uiConfig.symbolPreset);
    const palette = resolveTheme(this.uiConfig.theme, this.uiConfig.colorBlindMode);
    const embeddedPanel = !this.nativePanelMode && this.panelData;
    const openLayout = embeddedPanel ? resolvePanelLayout(this.size.columns, 'on', true) : resolvePanelLayout(this.size.columns, 'off', false);
    const panelProgress = embeddedPanel ? this.panelAnimator.current() : 0;
    const animatedPanelWidth = embeddedPanel ? Math.round(openLayout.panelWidth * panelProgress) : 0;
    const effectiveMode: 'hidden' | 'split' | 'drawer' =
      !embeddedPanel || animatedPanelWidth <= 0 ? 'hidden' : openLayout.mode;
    const panelLayout = {
      mode: effectiveMode,
      chatColumns:
        effectiveMode === 'split'
          ? Math.max(20, Math.min(this.size.columns - animatedPanelWidth, 102))
          : this.size.columns,
      panelWidth: animatedPanelWidth,
    };
    const width = Math.max(1, Math.min(panelLayout.chatColumns - 2, 100));
    const inputWidth = composerTextWidth(width, this.uiConfig.composerShape);
    const inputHeight = this.input ? composerViewport(this.input, this.inputCursor, inputWidth, secret).length : 1;
    const fixedChrome = chromeRowCount(this.uiConfig.composerShape);
    const approvalHeight = req ? 4 : 0;
    const rowBudget = Math.max(1, this.size.rows - 1 - fixedChrome - inputHeight - approvalHeight);
    const totalChatHeight = rowBudget + approvalHeight + fixedChrome + inputHeight;
    return {
      req,
      secret,
      symbols,
      palette,
      panelLayout,
      width,
      inputWidth,
      inputHeight,
      fixedChrome,
      approvalHeight,
      rowBudget,
      totalChatHeight,
    };
  }

  private getDisplayLines(width: number): DisplayLine[] {
    const symbols = resolveSymbols(this.uiConfig.symbolPreset);
    const key = `${width}:${this.uiConfig.symbolPreset}:${this.uiConfig.hideThinkingBlock}:${this.uiConfig.hideToolActivity}:${this.view.rows.length}:${this.view.rows.at(-1)?.id ?? ''}:${this.view.rows.at(-1)?.text.length ?? 0}`;
    if (key === this.cachedLinesKey) return this.cachedLines;
    this.cachedLinesKey = key;
    this.cachedLines = messageLines(this.view.rows, width, {
      hideThinkingBlock: this.uiConfig.hideThinkingBlock,
      hideToolActivity: this.uiConfig.hideToolActivity,
      symbols,
    });
    return this.cachedLines;
  }

  private getPanelRows(): PanelRow[] {
    if (!this.panelData) return [];
    const symbols = resolveSymbols(this.uiConfig.symbolPreset);
    const palette = resolveTheme(this.uiConfig.theme, this.uiConfig.colorBlindMode);
    return buildPanelRows(this.uiConfig.panelTab, this.panelData, palette, symbols);
  }

  private reconcileViewport(): void {
    const m = this.computeMetrics();
    const lines = this.getDisplayLines(m.width);
    const nextIds = lines.map(l => l.id);
    this.offset = anchorOffset(
      this.previousViewport.lines,
      nextIds,
      this.offset,
      this.previousViewport.height,
      m.rowBudget,
      this.historyAnchor,
    );
    this.previousViewport = {lines: nextIds, height: m.rowBudget};
    this.historyAnchor = false;
  }

  private syncTimersAndProgress(): void {
    const activity = this.currentActivity();
    const animated = activity === 'Working' || activity === 'Sending' || this.loadingOlder;
    if (animated && !this.spinnerTimer) {
      this.spinnerTimer = setInterval(() => {
        if (!this.alive) return;
        this.spinnerFrame = (this.spinnerFrame + 1) % 10;
        this.driver.requestRender();
      }, 100);
    } else if (!animated && this.spinnerTimer) {
      clearInterval(this.spinnerTimer);
      this.spinnerTimer = null;
    }

    const progressState: ProgressState = !this.uiConfig.showProgress
      ? 'clear'
      : this.pending.length > 0
        ? 'attention'
        : this.sendUnknown || activity === 'Error' || activity === 'Failed' || activity === 'Disconnected'
          ? 'error'
          : activity === 'Working' || activity === 'Sending'
            ? 'indeterminate'
            : 'clear';
    this.driver.setProgress(progressState);
  }

  private onStateChanged(immediate = false): void {
    if (!this.alive) return;
    this.cachedLinesKey = '';
    this.reconcileViewport();
    this.syncTimersAndProgress();
    this.driver.requestRender(immediate);
  }

  private renderFrame(): RenderedFrame {
    const m = this.computeMetrics();
    const lines = this.getDisplayLines(m.width);
    const activity = this.currentActivity();
    const connection =
      this.account === 'Sign in required' || this.account === 'Connection unavailable' ? this.account : '';
    const status = [connection, activity, this.isMain() && !this.mainCanSend ? 'view only' : '']
      .filter(Boolean)
      .join(' · ');
    const title = `${m.symbols.brand} Dot${demo ? ' · Demo' : cloudRpc ? (this.isMain() ? ' · Main' : ' · Cloud') : ''}${localMode ? ' · Local' : ''}`;
    const placeholder = this.busy
      ? 'Sending…'
      : this.sendUnknown
        ? 'Use /sync to check the previous send'
        : this.isMain() && !this.mainCanSend
          ? 'Sign in to send'
          : 'Message Dot';
    const messageCount = this.view.rows.filter(
      r => r.kind === 'you' || r.kind === 'assistant' || r.kind === 'participant',
    ).length;
    const hiddenThinkingCount = this.uiConfig.hideThinkingBlock
      ? this.view.rows.filter(r => r.kind === 'summary').length
      : 0;
    const hiddenToolCount = this.uiConfig.hideToolActivity
      ? this.view.rows.filter(r => r.kind === 'tool' && r.status !== 'failed').length
      : 0;

    return renderAppFrame({
      columns: this.size.columns,
      rows: this.size.rows,
      lines,
      offset: this.offset,
      rowBudget: m.rowBudget,
      input: this.input,
      inputCursor: this.inputCursor,
      secret: m.secret,
      busy: this.busy,
      placeholder,
      status,
      title,
      request: m.req,
      pendingCount: this.pending.length,
      uiConfig: this.uiConfig,
      spinnerFrame: this.spinnerFrame,
      tokenRate: this.tokenRate,
      messageCount,
      hasOlderHistory: !!this.historyCursor,
      loadingOlder: this.loadingOlder,
      hiddenThinkingCount,
      hiddenToolCount,
      panelData: this.nativePanelMode ? undefined : this.panelData,
      panelScroll: this.panelScroll,
      panelSelectedId: this.panelSelectedId,
      panelFocused: m.panelLayout.mode === 'drawer' || (m.panelLayout.mode === 'split' && this.focus === 'panel'),
      panelProgress: this.panelData ? this.panelAnimator.current() : 0,
      overlay: this.overlay,
      toast: this.toast,
    });
  }

  private connectBackend(): void {
    backend!.on('notification', (e: any) => {
      if (!this.alive) return;
      const main = cloudRpc?.primary?.rootThreadId === backend?.activeThreadId;
      if (e.method === 'turn/started') {
        this.streamMetrics = {startMs: Date.now(), chars: 0};
      } else if (e.method === 'item/agentMessage/delta') {
        this.trackDelta(e.params?.delta);
      } else if (e.method === 'turn/completed') {
        this.streamMetrics = null;
      }
      if (!(main && ['item/agentMessage/delta', 'item/started', 'item/completed'].includes(e.method))) {
        this.view = ingest(this.view, e);
        if (!main) this.notifications.observe(this.view.rows);
      }
      if (e.method === 'account/login/completed') {
        this.add(
          'system',
          e.params.success
            ? cloudRpc
              ? 'Signed in. Restart Dot to connect your main conversation.'
              : 'Signed in. Use /new to start.'
            : e.params.error ?? 'Login failed',
        );
        void backend!
          .accountRead()
          .then((r: any) => {
            this.account = r.account ? 'Signed in' : 'Sign in required';
            this.onStateChanged();
          })
          .catch(() => {});
      }
      if (e.method === 'serverRequest/resolved') {
        this.pending = this.pending.filter(x => x.id !== e.params.requestId);
      }
      this.onStateChanged();
    });

    backend!.on('request', (r: any) => {
      if (!this.alive) return;
      if (!this.pending.some(x => x.id === r.id)) {
        this.pending = [...this.pending, r];
        this.onStateChanged(true);
      }
    });

    backend!.on('close', () => {
      if (!this.alive) return;
      this.ready = false;
      this.view = {...this.view, status: 'Disconnected'};
      this.add('error', 'Connection closed. Restart Dot to reconnect. Unconfirmed messages will not be resent.');
    });

    cloudRpc?.on('connectionState', (state: 'reconnecting' | 'connected') => {
      if (!this.alive || !this.view.threadId) return;
      if (state === 'reconnecting' && this.pending.length) {
        this.pending = [];
        this.add('system', 'Pending requests expired when the connection closed.');
      }
      if (this.isMain()) {
        // Main messaging has its own HTTP and room subscription transports.
        // An auxiliary hosted socket must not disable text sends or room events.
        if (state === 'connected') this.roomSyncRequest?.();
      } else {
        this.ready = state === 'connected';
        this.view = {...this.view, status: state === 'reconnecting' ? 'Reconnecting' : 'Ready'};
        if (state === 'connected') {
          const threadId = this.view.threadId;
          void backend!.threadTurnsList(threadId!, {limit: 50, sortDirection: 'desc', itemsView: 'full'})
            .then((page: any) => {
              if (!this.alive || this.view.threadId !== threadId) return;
              this.view = hydrateTurns([...(page.data ?? [])].reverse(), threadId!);
              this.notifications.seed(this.view.rows);
              this.onStateChanged();
            }).catch(() => {});
        }
      }
      this.onStateChanged();
    });

    backend!.on('protocolError', (e: any) => {
      if (this.alive) this.add('error', e.message);
    });

    void backend!
      .start()
      .then(() => backend!.accountRead())
      .then((a: any) => {
        if (!this.alive) return;
        this.ready = true;
        this.account = a.account ? 'Signed in' : 'Sign in required';
        this.startPanelSync();
        if (this.nativePanelMode) void this.setNativePanelVisible(this.desiredPanelOpen);
        this.onStateChanged();
        const explicitResume = option('--resume');
        const savedThread =
          !explicitResume && this.restoredState && !this.restoredState.isMainThread
            ? this.restoredState.threadId
            : undefined;
        const resume = explicitResume ?? savedThread ?? cloudRpc?.primary?.rootThreadId;
        if (resume) {
          return this.openThread(resume).catch(err => {
            if (savedThread && cloudRpc?.primary?.rootThreadId && savedThread !== cloudRpc.primary.rootThreadId) {
              return this.openThread(cloudRpc.primary.rootThreadId);
            }
            throw err;
          });
        }
      })
      .catch(e => {
        if (!this.alive) return;
        this.account = 'Connection unavailable';
        this.view = {...this.view, status: 'Error'};
        this.add('error', e instanceof Error ? e.message : String(e));
      });
  }

  private startPanelSync(): void {
    if (demo || this.nativePanelMode || !cloudRpc?.primary?.primaryTboId) return;
    void this.refreshPanel();
    if (this.panelTimer) clearInterval(this.panelTimer);
    this.panelTimer = setInterval(() => void this.refreshPanel(), 120_000);
  }

  private async refreshPanel(): Promise<void> {
    if (demo) {
      this.panelData = createDemoPanelData(demoLang);
      this.driver.requestRender();
      return;
    }
    const dotId = cloudRpc?.primary?.primaryTboId;
    if (!dotId || !authBackend) return;
    this.panelData = {...(this.panelData ?? EMPTY_PANEL_DATA), loading: true, error: undefined};
    this.driver.requestRender();
    try {
      const next = await loadDotPanelData(authBackend, {
        dotId,
        rootThreadId: cloudRpc?.primary?.rootThreadId,
      });
      if (this.alive) {
        this.panelData = next;
        this.driver.requestRender();
      }
    } catch (e) {
      if (this.alive) {
        this.panelData = {
          ...(this.panelData ?? EMPTY_PANEL_DATA),
          loading: false,
          error: e instanceof Error ? e.message : 'Panel sync failed',
        };
        this.driver.requestRender();
      }
    }
  }

  private startRoomSubscription(): void {
    this.roomCleanup?.();
    this.roomCleanup = null;
    if (!this.ready || !this.isMain() || !cloudRpc?.primary?.messagingRoomId) return;
    const roomId = cloudRpc.primary.messagingRoomId;
    const threadId = this.view.threadId!;
    let stopped = false;
    const active = () => !stopped && this.alive && backend?.activeThreadId === threadId;

    const sync = new MainHistorySync(
      this.mainCursor,
      options => loadMainHistoryPage(authBackend!, {roomId, ...options}),
      items => {
        if (!active()) return;
        if (this.view.threadId === threadId) {
          this.view = {
            ...mergeRoomRows(this.view, items, this.mainSenders),
            status: this.sendUnknown ? 'Send unconfirmed' : 'Ready',
          };
          this.notifications.observe(this.view.rows);
          this.onStateChanged();
        }
      },
      () => {
        if (!active()) return;
        if (this.view.threadId === threadId) {
          this.view = {...this.view, status: 'Message sync paused'};
          this.onStateChanged();
        }
      },
    );
    const events = new CloudEvents(authBackend!, roomId);
    this.roomSyncRequest = () => sync.request();
    const live = new CloudLive(authBackend!, roomId);
    live.on('status', status => {
      if (active()) {
        this.mainActivity = status;
        this.onStateChanged();
      }
    });
    events.on('message', (_roomId, message) => {
      if (active() && this.view.threadId === threadId) {
        this.view = mergeRoomRows(this.view, [message], this.mainSenders);
        this.notifications.observe(this.view.rows);
        this.onStateChanged();
      }
    });
    events.on('resync', () => sync.request());
    events.start();
    live.start();
    const timer = setInterval(() => sync.request(), 60_000);
    this.roomCleanup = () => {
      stopped = true;
      this.roomSyncRequest = null;
      clearInterval(timer);
      sync.close();
      events.close();
      live.close();
      this.mainActivity = 'Unknown';
    };
  }

  private async openThread(id: string): Promise<void> {
    const result: any = await backend!.threadResume(id);
    this.failedCursor = null;
    this.tokenRate = undefined;
    if (cloudRpc?.primary?.rootThreadId === id && cloudRpc.primary.messagingRoomId) {
      const [page, senders] = await Promise.all([
        loadMainHistoryPage(authBackend!, {roomId: cloudRpc.primary.messagingRoomId}),
        loadMainHistorySenders(authBackend!, {
          roomId: cloudRpc.primary.messagingRoomId,
          dotId: cloudRpc.primary.primaryTboId!,
        }),
      ]);
      this.mainSenders = senders;
      this.mainSender ??= new CloudMainSender(authBackend!, cloudRpc.primary.messagingRoomId);
      this.mainCanSend = true;
      this.mainCursor = page.items.at(-1)?.id ?? null;
      this.view = {
        ...initialView,
        threadId: id,
        rows: roomRows(page.items, senders),
        status: this.sendUnknown ? 'Send unconfirmed' : 'Ready',
      };
      this.historyCursor = page.previousCursor;
      this.notifications.seed(this.view.rows);
      this.startRoomSubscription();
    } else {
      this.roomCleanup?.();
      this.roomCleanup = null;
      this.view = hydrateTurns(
        result.initialTurnsPage ? [...result.initialTurnsPage.data].reverse() : result.thread.turns ?? [],
        id,
      );
      this.historyCursor = result.initialTurnsPage?.nextCursor ?? null;
      this.notifications.seed(this.view.rows);
    }
    this.persistResumeState(false);
    this.onStateChanged(true);
  }

  private async loadOlder(background = false): Promise<void> {
    const threadId = backend?.activeThreadId;
    const page = this.historyCursor;
    if (!threadId || !page || this.loadingHistory || this.failedCursor === page) return;
    this.loadingHistory = true;
    this.loadingOlder = true;
    this.historyAnchor = !background || this.offset > 0;
    this.onStateChanged();
    try {
      const room = cloudRpc?.primary?.rootThreadId === threadId ? cloudRpc.primary.messagingRoomId : null;
      if (room) {
        const r = await loadMainHistoryPage(authBackend!, {roomId: room, before: page});
        if (backend!.activeThreadId !== threadId) return;
        this.historyCursor = r.previousCursor === page ? null : r.previousCursor;
        if (this.view.threadId === threadId) {
          this.view = {
            ...mergeRoomRows(this.view, r.items, this.mainSenders),
            status: this.sendUnknown ? 'Send unconfirmed' : 'Ready',
          };
        }
      } else {
        const r: any = await backend!.threadTurnsList(threadId, {
          cursor: page,
          limit: 50,
          sortDirection: 'desc',
          itemsView: 'full',
        });
        if (backend!.activeThreadId !== threadId) return;
        this.historyCursor = r.nextCursor === page ? null : r.nextCursor ?? null;
        if (this.view.threadId === threadId) {
          this.view = prependHistory(this.view, hydrateTurns([...r.data].reverse(), threadId).rows);
        }
      }
      this.notifications.seed(this.view.rows);
    } catch (e) {
      this.failedCursor = page;
      this.view = {...this.view, status: 'History sync paused'};
      this.add('error', e instanceof Error ? e.message : String(e));
    } finally {
      this.loadingHistory = false;
      this.loadingOlder = false;
      this.onStateChanged();
    }
  }

  private switchPanelTab(nextTab: PanelTab): void {
    this.panelScroll = 0;
    this.panelSelectedId = undefined;
    this.updateUi({panelTab: nextTab});
  }

  private scrollChatBy(delta: number): void {
    if (!delta) return;
    const m = this.computeMetrics();
    const lines = this.getDisplayLines(m.width);
    const next = scrollOffset(this.offset, delta, lines.length, m.rowBudget);
    if (next !== this.offset) {
      this.offset = next;
      this.driver.requestRender();
    }
    if (delta > 0 && this.historyCursor && next >= Math.max(0, lines.length - m.rowBudget)) {
      void this.loadOlder();
    }
  }

  private scrollPanelBy(delta: number): void {
    if (!delta || !this.panelData) return;
    const m = this.computeMetrics();
    const panelRows = this.getPanelRows();
    const panelTotalH = m.panelLayout.mode === 'drawer' ? Math.max(8, this.size.rows - 1) : m.totalChatHeight;
    const hasDetail = !!this.panelSelectedId && panelRows.some(r => r.type === 'item' && r.itemId === this.panelSelectedId);
    const listH = panelListHeight(panelTotalH, hasDetail);
    const maxScroll = maxPanelScroll(panelRows.length, listH);
    const next = Math.max(0, Math.min(maxScroll, this.panelScroll + delta));
    if (next !== this.panelScroll) {
      this.panelScroll = next;
      this.driver.requestRender();
    }
  }

  private movePanelSelection(direction: 1 | -1): void {
    const panelRows = this.getPanelRows();
    const indices = selectableRowIndices(panelRows);
    if (!indices.length) return;
    const currentIdx = this.panelSelectedId
      ? indices.findIndex(idx => {
          const r = panelRows[idx];
          return r?.type === 'item' && r.itemId === this.panelSelectedId;
        })
      : -1;
    const nextPos =
      currentIdx < 0
        ? direction > 0
          ? 0
          : indices.length - 1
        : Math.max(0, Math.min(indices.length - 1, currentIdx + direction));
    const targetRowIdx = indices[nextPos]!;
    const targetRow = panelRows[targetRowIdx];
    if (targetRow?.type !== 'item') return;
    this.panelSelectedId = targetRow.itemId;
    const m = this.computeMetrics();
    const panelTotalH = m.panelLayout.mode === 'drawer' ? Math.max(8, this.size.rows - 1) : m.totalChatHeight;
    const listH = panelListHeight(panelTotalH, true);
    if (targetRowIdx < this.panelScroll) this.panelScroll = targetRowIdx;
    else if (targetRowIdx >= this.panelScroll + listH) this.panelScroll = targetRowIdx - listH + 1;
    this.driver.requestRender(true);
  }

  private applySettingCycle(index: number, dir: 1 | -1 = 1): void {
    const item = SETTING_ITEMS[index];
    if (!item) return;
    const patch = item.cycle(this.uiConfig, dir);
    if (patch.panel !== undefined) {
      this.setPanelVisibility(patch.panel);
    } else {
      this.updateUi(patch);
    }
    this.showToast(`${item.label}: ${item.valueLabel(this.uiConfig)}`);
  }

  private handleOverlayInput(event: InputEvent): void {
    const ov = this.overlay;
    if (!ov) return;

    if (event.type !== 'key') return;
    if (event.ctrl && event.name === 'c') {
      this.shutdown();
      return;
    }

    if (ov.kind === 'settings') {
      if (event.name === 'escape' || event.text === 'q') {
        this.overlay = null;
        this.driver.requestRender(true);
        return;
      }
      if (event.name === 'up' || event.text === 'k') {
        const nextIdx = (ov.selectedIndex - 1 + SETTING_ITEMS.length) % SETTING_ITEMS.length;
        const bodyH = Math.max(1, computeOverlayBounds(this.size.columns, this.size.rows, 'settings').height - 4);
        let nextScroll = ov.scroll;
        if (nextIdx < nextScroll) nextScroll = nextIdx;
        else if (nextIdx >= nextScroll + bodyH) nextScroll = nextIdx - bodyH + 1;
        this.overlay = {...ov, selectedIndex: nextIdx, scroll: nextScroll};
        this.driver.requestRender(true);
        return;
      }
      if (event.name === 'down' || event.text === 'j') {
        const nextIdx = (ov.selectedIndex + 1) % SETTING_ITEMS.length;
        const bodyH = Math.max(1, computeOverlayBounds(this.size.columns, this.size.rows, 'settings').height - 4);
        let nextScroll = ov.scroll;
        if (nextIdx < nextScroll) nextScroll = nextIdx;
        else if (nextIdx >= nextScroll + bodyH) nextScroll = nextIdx - bodyH + 1;
        this.overlay = {...ov, selectedIndex: nextIdx, scroll: nextScroll};
        this.driver.requestRender(true);
        return;
      }
      if (event.name === 'return' || event.name === 'right' || event.text === ' ') {
        this.applySettingCycle(ov.selectedIndex, 1);
        return;
      }
      if (event.name === 'left') {
        this.applySettingCycle(ov.selectedIndex, -1);
        return;
      }
      return;
    }

    // Help / Info overlays
    if (event.name === 'up' || event.text === 'k') {
      this.overlay = {...ov, scroll: Math.max(0, ov.scroll - 1)};
      this.driver.requestRender(true);
      return;
    }
    if (event.name === 'down' || event.text === 'j') {
      this.overlay = {...ov, scroll: ov.scroll + 1};
      this.driver.requestRender(true);
      return;
    }
    if (event.name === 'pageup') {
      this.overlay = {...ov, scroll: Math.max(0, ov.scroll - 6)};
      this.driver.requestRender(true);
      return;
    }
    if (event.name === 'pagedown') {
      this.overlay = {...ov, scroll: ov.scroll + 6};
      this.driver.requestRender(true);
      return;
    }
    this.overlay = null;
    this.driver.requestRender(true);
  }

  private handleInputEvent(event: InputEvent): void {
    this.notifications.acknowledge();
    if (this.overlay) {
      this.handleOverlayInput(event);
      return;
    }

    if (event.type === 'paste') {
      const m = this.computeMetrics();
      const panelFocused = m.panelLayout.mode === 'drawer' || (m.panelLayout.mode === 'split' && this.focus === 'panel');
      if (panelFocused || this.busy) return;
      this.input = this.input.slice(0, this.inputCursor) + event.text + this.input.slice(this.inputCursor);
      this.inputCursor += event.text.length;
      this.onStateChanged(true);
      return;
    }

    if (event.type !== 'key') return;

    this.handleKey(event);
  }

  private handleKey(key: KeyEvent): void {
    if (key.ctrl && key.name === 'c') {
      this.shutdown();
      return;
    }
    if (key.ctrl && key.name === 'l') {
      this.driver.forceFullRedraw();
      return;
    }

    const m = this.computeMetrics();
    if (this.nativePanelMode && (key.ctrl && key.name === 'p' || key.name === 'tab')) {
      void this.setNativePanelVisible(true, true);
      return;
    }
    if (key.ctrl && key.name === 'b') {
      if (this.nativePanelMode) {
        if (!this.rexPanel) void this.setNativePanelVisible(true);
        else {
          void this.rexPanel.toggle().then(result => {
            this.desiredPanelOpen = result.opened;
            this.persistResumeState();
            if (!result.opened) this.driver.requestRender();
          });
        }
        return;
      }
      if (this.panelData) {
        const nextVis: PanelVisibility = this.panelAnimator.targetOpen() ? 'off' : 'on';
        this.setPanelVisibility(nextVis);
      }
      return;
    }
    if (key.ctrl && key.name === 'p') {
      if (m.panelLayout.mode === 'split') {
        this.focus = this.focus === 'panel' ? 'chat' : 'panel';
        this.driver.requestRender(true);
      } else if (this.panelData) {
        this.focus = 'panel';
        this.setPanelVisibility('on');
      }
      return;
    }
    if (key.ctrl && key.name === 't') {
      const next = !this.uiConfig.hideThinkingBlock;
      this.updateUi({hideThinkingBlock: next});
      this.showToast(`Thinking: ${next ? 'hidden' : 'shown'}`);
      return;
    }
    if (key.ctrl && key.name === 'o') {
      const next = !this.uiConfig.hideToolActivity;
      this.updateUi({hideToolActivity: next});
      this.showToast(`Tools: ${next ? 'hidden' : 'shown'}`);
      return;
    }
    if (key.name === 'tab' && m.panelLayout.mode !== 'hidden') {
      const idx = PANEL_TABS.indexOf(this.uiConfig.panelTab);
      const step = key.shift ? -1 : 1;
      this.switchPanelTab(PANEL_TABS[(idx + step + PANEL_TABS.length) % PANEL_TABS.length]!);
      return;
    }

    const panelFocused = m.panelLayout.mode === 'drawer' || (m.panelLayout.mode === 'split' && this.focus === 'panel');
    if (panelFocused) {
      if (key.name === 'escape') {
        this.focus = 'chat';
        if (m.panelLayout.mode === 'drawer') this.setPanelVisibility('off');
        else this.driver.requestRender(true);
        return;
      }
      if (key.name === 'up' || key.text === 'k') {
        this.movePanelSelection(-1);
        return;
      }
      if (key.name === 'down' || key.text === 'j') {
        this.movePanelSelection(1);
        return;
      }
      if (key.name === 'left') {
        const idx = PANEL_TABS.indexOf(this.uiConfig.panelTab);
        this.switchPanelTab(PANEL_TABS[(idx - 1 + PANEL_TABS.length) % PANEL_TABS.length]!);
        return;
      }
      if (key.name === 'right') {
        const idx = PANEL_TABS.indexOf(this.uiConfig.panelTab);
        this.switchPanelTab(PANEL_TABS[(idx + 1) % PANEL_TABS.length]!);
        return;
      }
      if (key.name === 'pageup' || (key.ctrl && key.name === 'u')) {
        this.scrollPanelBy(-Math.max(3, Math.floor(this.size.rows * 0.45)));
        return;
      }
      if (key.name === 'pagedown' || (key.ctrl && key.name === 'd')) {
        this.scrollPanelBy(Math.max(3, Math.floor(this.size.rows * 0.45)));
        return;
      }
      if (key.name === 'home') {
        this.panelScroll = 0;
        this.driver.requestRender(true);
        return;
      }
      if (key.name === 'end') {
        this.scrollPanelBy(9999);
        return;
      }
      if (key.text === 'r') {
        void this.refreshPanel();
        return;
      }
      if (key.name === 'return') {
        if (this.panelSelectedId) {
          this.panelSelectedId = undefined;
          this.driver.requestRender(true);
        } else {
          this.movePanelSelection(1);
        }
        return;
      }
      return;
    }

    if (key.name === 'escape') {
      if (this.isMain()) {
        this.add('system', 'Open the conversation to interrupt a running Dot task.');
        return;
      }
      void Promise.resolve()
        .then(() => backend?.turnInterrupt())
        .catch(e => this.add('error', e instanceof Error ? e.message : String(e)));
      return;
    }

    const pageStep = Math.max(3, Math.floor(m.rowBudget * 0.7));
    if (key.name === 'pageup' || key.name === 'pagedown' || (key.shift && (key.name === 'up' || key.name === 'down'))) {
      const delta = key.name === 'pageup' ? pageStep : key.name === 'pagedown' ? -pageStep : key.name === 'up' ? 3 : -3;
      this.scrollChatBy(delta);
      return;
    }
    if (!this.input && (key.name === 'up' || key.name === 'down')) {
      this.scrollChatBy(key.name === 'up' ? 1 : -1);
      return;
    }
    if (!this.input && key.ctrl && key.name === 'u') {
      this.scrollChatBy(Math.max(3, Math.floor(m.rowBudget * 0.5)));
      return;
    }
    if (!this.input && key.ctrl && key.name === 'd') {
      this.scrollChatBy(-Math.max(3, Math.floor(m.rowBudget * 0.5)));
      return;
    }
    if (key.name === 'home' && !this.input) {
      this.scrollChatBy(this.getDisplayLines(m.width).length);
      return;
    }
    if (key.name === 'end') {
      if (this.input) {
        this.inputCursor = this.input.length;
        this.driver.requestRender(true);
      } else if (this.offset !== 0) {
        this.offset = 0;
        this.driver.requestRender(true);
      }
      return;
    }

    if (this.busy) return;

    if (key.ctrl && key.name === 'a') {
      this.inputCursor = 0;
      this.driver.requestRender(true);
      return;
    }
    if (key.ctrl && key.name === 'e') {
      this.inputCursor = this.input.length;
      this.driver.requestRender(true);
      return;
    }
    if (key.ctrl && key.name === 'k') {
      this.input = this.input.slice(0, this.inputCursor);
      this.onStateChanged(true);
      return;
    }
    if (key.ctrl && key.name === 'u') {
      this.input = this.input.slice(this.inputCursor);
      this.inputCursor = 0;
      this.onStateChanged(true);
      return;
    }
    if (key.ctrl && key.name === 'w') {
      if (this.inputCursor > 0) {
        const before = this.input.slice(0, this.inputCursor).replace(/\S+\s*$/, '');
        this.input = before + this.input.slice(this.inputCursor);
        this.inputCursor = before.length;
        this.onStateChanged(true);
      }
      return;
    }
    if (key.name === 'return' && (key.meta || key.shift)) {
      this.input = this.input.slice(0, this.inputCursor) + '\n' + this.input.slice(this.inputCursor);
      this.inputCursor += 1;
      this.onStateChanged(true);
      return;
    }
    if (key.name === 'return') {
      const text = this.input;
      this.inputCursor = 0;
      void this.submit(text);
      return;
    }
    if (key.name === 'left') {
      this.inputCursor = previousCursor(this.input, this.inputCursor);
      this.driver.requestRender(true);
      return;
    }
    if (key.name === 'right') {
      this.inputCursor = nextCursor(this.input, this.inputCursor);
      this.driver.requestRender(true);
      return;
    }
    if (key.name === 'home') {
      this.inputCursor = 0;
      this.driver.requestRender(true);
      return;
    }
    if (key.name === 'backspace') {
      if (this.inputCursor > 0) {
        const prev = previousCursor(this.input, this.inputCursor);
        this.input = this.input.slice(0, prev) + this.input.slice(this.inputCursor);
        this.inputCursor = prev;
        this.onStateChanged(true);
      }
      return;
    }
    if (key.name === 'delete') {
      if (this.inputCursor < this.input.length) {
        const next = nextCursor(this.input, this.inputCursor);
        this.input = this.input.slice(0, this.inputCursor) + this.input.slice(next);
        this.onStateChanged(true);
      }
      return;
    }
    if (key.ctrl || key.meta) return;
    if (key.text) {
      this.input = this.input.slice(0, this.inputCursor) + key.text + this.input.slice(this.inputCursor);
      this.inputCursor += key.text.length;
      this.onStateChanged(true);
    }
  }

  private handleUiCommand(cmd: string, value: string): boolean {
    if (cmd === '/notify') {
      if (value === 'test') {
        this.notifications.test();
        this.showToast('Test notification sent');
        return true;
      }
      if (value && value !== 'on' && value !== 'off') throw Error('/notify on|off|test');
      const enabled = value ? value === 'on' : !this.uiConfig.notifications;
      this.updateUi({notifications: enabled});
      this.showToast(`New message alerts: ${enabled ? 'on' : 'off'}`);
      return true;
    }
    if (cmd === '/settings') {
      this.overlay = {kind: 'settings', selectedIndex: 0, scroll: 0};
      this.driver.requestRender(true);
      return true;
    }
    if (cmd === '/theme') {
      const next = (value || (this.uiConfig.theme === 'titanium' ? 'light' : 'titanium')) as ThemeName;
      if (!THEMES.includes(next)) throw Error(`/theme ${THEMES.join(' | ')}`);
      this.updateUi({theme: next});
      this.showToast(`Theme: ${next}`);
      return true;
    }
    if (cmd === '/composer') {
      const idx = COMPOSER_SHAPES.indexOf(this.uiConfig.composerShape);
      const next = (value || COMPOSER_SHAPES[(idx + 1) % COMPOSER_SHAPES.length]!) as ComposerShape;
      if (!COMPOSER_SHAPES.includes(next)) throw Error(`/composer ${COMPOSER_SHAPES.join(' | ')}`);
      this.updateUi({composerShape: next});
      this.showToast(`Composer: ${next}`);
      return true;
    }
    if (cmd === '/symbols') {
      const idx = SYMBOL_PRESETS.indexOf(this.uiConfig.symbolPreset);
      const next = (value || SYMBOL_PRESETS[(idx + 1) % SYMBOL_PRESETS.length]!) as SymbolPreset;
      if (!SYMBOL_PRESETS.includes(next)) throw Error(`/symbols ${SYMBOL_PRESETS.join(' | ')}`);
      this.updateUi({symbolPreset: next});
      this.showToast(`Symbols: ${next}`);
      return true;
    }
    if (cmd === '/statusline') {
      const next = !this.uiConfig.statusLineTransparent;
      this.updateUi({statusLineTransparent: next});
      this.showToast(`Status line: ${next ? 'transparent' : 'solid'}`);
      return true;
    }
    if (cmd === '/colorblind') {
      const next = !this.uiConfig.colorBlindMode;
      this.updateUi({colorBlindMode: next});
      this.showToast(`Color-blind: ${next ? 'on' : 'off'}`);
      return true;
    }
    if (cmd === '/thinking') {
      const next = !this.uiConfig.hideThinkingBlock;
      this.updateUi({hideThinkingBlock: next});
      this.showToast(`Thinking: ${next ? 'hidden' : 'shown'}`);
      return true;
    }
    if (cmd === '/tools') {
      const next = !this.uiConfig.hideToolActivity;
      this.updateUi({hideToolActivity: next});
      this.showToast(`Tools: ${next ? 'hidden' : 'shown'}`);
      return true;
    }
    if (cmd === '/rate') {
      const next = !this.uiConfig.tokenRate;
      this.updateUi({tokenRate: next});
      this.showToast(`Token rate: ${next ? 'on' : 'off'}`);
      return true;
    }
    if (cmd === '/panel') {
      if (this.nativePanelMode) {
        if (value === 'off') { this.setPanelVisibility('off'); return true; }
        if (!value) {
          if (!this.rexPanel) void this.setNativePanelVisible(true);
          else {
            void this.rexPanel.toggle().then(result => {
              this.desiredPanelOpen = result.opened;
              this.persistResumeState();
            });
          }
          return true;
        }
        if (value === 'on' || value === 'auto') { this.setPanelVisibility(value); return true; }
        const tab = value === 'all' ? 'overview' : value;
        if (value === 'refresh' || (PANEL_TABS as readonly string[]).includes(tab)) {
          void this.setNativePanelVisible(true).then(() => value === 'refresh' ? this.rexPanel?.refresh() : this.rexPanel?.selectTab(tab as PanelTab));
          return true;
        }
        throw Error('/panel [on|off|auto|refresh|overview|routines|devices|plugins]');
      }
      if (!this.panelData) throw Error('Side panel is only available for cloud Dot or demo mode.');
      const arg = value.trim().toLowerCase();
      if (!arg) {
        const next: PanelVisibility = this.panelAnimator.targetOpen() ? 'off' : 'on';
        this.setPanelVisibility(next);
        this.showToast(`Panel: ${next}`);
        return true;
      }
      if (arg === 'refresh') {
        void this.refreshPanel();
        this.showToast('Refreshing panel…');
        return true;
      }
      if ((PANEL_VISIBILITIES as readonly string[]).includes(arg)) {
        this.setPanelVisibility(arg as PanelVisibility);
        this.showToast(`Panel: ${arg}`);
        return true;
      }
      const normalizedTab = arg === 'all' ? 'overview' : arg;
      if ((PANEL_TABS as readonly string[]).includes(normalizedTab)) {
        this.panelScroll = 0;
        this.panelSelectedId = undefined;
        this.uiConfig = {...this.uiConfig, panelTab: normalizedTab as PanelTab};
        this.setPanelVisibility('on');
        this.showToast(`Panel: ${normalizedTab}`);
        return true;
      }
      throw Error('/panel [on|off|auto|refresh|overview|routines|devices|plugins]');
    }
    return false;
  }

  private async submit(raw: string): Promise<void> {
    if (!raw.trim() || this.lock) return;
    this.lock = true;
    this.input = '';
    this.inputCursor = 0;
    this.busy = true;
    this.offset = 0;
    this.onStateChanged(true);
    try {
      const [cmd, ...words] = raw.trim().split(' ');
      const value = words.join(' ');
      const req = this.pending[0];
      if (cmd === '/quit') {
        this.shutdown();
        return;
      }
      if (cmd === '/help') {
        this.overlay = {kind: 'help', scroll: 0};
        this.driver.requestRender(true);
        return;
      }
      if (this.handleUiCommand(cmd!, value)) return;
      if (cmd === '/open') {
        const url =
          req?.params?.url ??
          this.link ??
          (this.isMain() ? selectedDotUrl(args) ?? `https://chatgpt.com/dots/${cloudRpc?.primary?.primaryTboId}` : undefined);
        if (!url || new URL(url).protocol !== 'https:') throw Error('No HTTPS authorization link available.');
        const child = spawn('open', ['-a', 'Dia', url], {stdio: 'ignore'});
        child.on('error', e => this.add('error', e.message));
        child.on('exit', code => {
          if (code) this.add('error', 'Could not open Dia. Copy the displayed URL into your browser.');
        });
        return;
      }
      if (cmd === '/details') {
        if (!this.pending[0]) throw Error('No pending request.');
        this.pending = this.pending.map((r, i) => (i === 0 ? {...r, reviewed: true} : r));
        this.openInfoOverlay('Request Details', JSON.stringify(this.pending[0].params, null, 2));
        return;
      }
      if (cmd === '/allow' || cmd === '/deny' || cmd === '/answer') {
        const r = this.pending[0];
        if (!r) throw Error('No pending request.');
        if (cmd === '/allow' && !r.reviewed) throw Error('Use /details to review the complete request before approving.');
        const result = cmd === '/answer' ? JSON.parse(value) : approvalResponse(r, cmd === '/allow');
        if (cmd === '/answer') {
          validateAnswer(r, result);
          if (r.method === 'mcpServer/elicitation/request' && result.action === 'accept') {
            const validate = new Ajv({strict: false}).compile(r.params.requestedSchema);
            if (!validate(result.content)) throw Error('Form validation failed: ' + JSON.stringify(validate.errors));
          }
        }
        if (demo) this.showToast('Demo response recorded');
        else backend!.respond(r.id, result);
        this.pending = this.pending.slice(1);
        this.onStateChanged(true);
        return;
      }
      if (demo) {
        if (cmd === '/new') {
          this.view = initialView;
          this.pending = [];
          this.tokenRate = undefined;
          this.onStateChanged(true);
          return;
        }
        if (cmd === '/status') {
          this.openInfoOverlay('Status', 'Offline demo · no credentials or network');
          return;
        }
        if (cmd === '/demo-approval') {
          this.pending = [
            ...this.pending,
            {
              id: 1,
              method: 'item/commandExecution/requestApproval',
              params: {command: 'ls ./reports', cwd: '/workspace', reason: 'List report files'},
            },
          ];
          this.onStateChanged(true);
          return;
        }
        if (cmd!.startsWith('/')) throw Error('This command requires a live app-server. Try /settings, /panel or /demo-approval.');
        this.add('you', raw);
        this.view = {...this.view, status: 'Working'};
        this.onStateChanged();
        this.streamMetrics = {startMs: Date.now(), chars: 0};
        const turnId = randomUUID();
        const itemId = randomUUID();
        for (const delta of [
          '这是演示回复。',
          '\n\n1. **示例重点**：支持 `titanium` 配色、原生硬件光标与 Markdown 层次',
          '\n2. **下一步**：输入 `/panel` 查看侧边栏或 `/settings` 调整样式',
        ]) {
          await new Promise(r => setTimeout(r, 180));
          if (!this.alive) return;
          this.trackDelta(delta);
          this.view = ingest(this.view, {method: 'item/agentMessage/delta', params: {turnId, itemId, delta}});
          this.onStateChanged();
        }
        this.streamMetrics = null;
        this.view = {...this.view, status: 'Ready'};
        this.onStateChanged(true);
        return;
      }
      if (!this.ready && cmd !== '/login' && cmd !== '/status') {
        throw Error('Dot is not connected. No local conversation will be substituted.');
      }
      if (cmd === '/login') {
        const a: any = await backend!.loginStart(value === 'device' ? 'chatgptDeviceCode' : 'chatgpt');
        this.link = a.authUrl ?? a.verificationUrl;
        this.add(
          'system',
          [a.authUrl ?? a.verificationUrl, a.userCode && `Code: ${a.userCode}`, 'Complete sign-in in Dia, then return here.']
            .filter(Boolean)
            .join('\n'),
        );
        return;
      }
      if (cmd === '/apps') {
        const r: any = await backend!.rpc.request('mcpServerStatus/list', {limit: 50});
        this.openInfoOverlay('MCP Apps', JSON.stringify(r, null, 2));
        return;
      }
      if (cmd === '/connect') {
        if (!value) throw Error('/connect <MCP server name>');
        const r: any = await backend!.rpc.request('mcpServer/oauth/login', {name: value});
        this.link = r.authorizationUrl;
        this.add('system', r.authorizationUrl ?? JSON.stringify(r));
        return;
      }
      if (cmd === '/older') {
        this.failedCursor = null;
        if (!this.historyCursor) throw Error('No older history page.');
        await this.loadOlder();
        return;
      }
      if (cmd === '/sync') {
        if (!this.isMain() || !this.mainSenders || !this.mainSender) throw Error('Open the main conversation first.');
        const options = {
          selfAccountUserId: this.mainSenders.selfAccountUserId,
          loadHistory: async () => {
            const page = await loadMainHistoryPage(authBackend!, {roomId: cloudRpc!.primary!.messagingRoomId!});
            return page.items;
          },
        };
        const confirmed = await this.mainSender.reconcile(options);
        const items = await options.loadHistory();
        if (confirmed) this.sendUnknown = false;
        this.view = {
          ...mergeRoomRows(this.view, confirmed ? [...items, confirmed] : items, this.mainSenders),
          status: this.sendUnknown && !confirmed ? 'Send unconfirmed' : 'Ready',
        };
        this.notifications.observe(this.view.rows);
        this.onStateChanged(true);
        return;
      }
      if (cmd === '/status') {
        const a: any = await backend!.accountRead();
        this.account = a.account ? 'Signed in' : 'Sign in required';
        this.openInfoOverlay('Status', `${a.account ? 'Signed in' : 'Sign in required'} · thread ${backend!.activeThreadId ?? 'none'}`);
        return;
      }
      if (cmd === '/stop') {
        if (this.isMain()) throw Error('Open the conversation to interrupt a running Dot task.');
        await backend!.turnInterrupt();
        return;
      }
      if (cmd === '/models') {
        const r: any = await backend!.modelList();
        this.openInfoOverlay('Models', r.data.map((m: any) => `${m.model ?? m.id}${m.isDefault ? ' · default' : ''}`).join('\n'));
        return;
      }
      if (cmd === '/model') {
        if (this.isMain()) throw Error('Choose the main Dot model in its browser settings.');
        if (!value) throw Error('/model <id>');
        this.model = value;
        this.showToast(`Model: ${value}`);
        return;
      }
      if (cmd === '/threads' || cmd === '/more') {
        const r: any = await backend!.threadList({
          limit: 15,
          currentAccountOnly: true,
          ...(cmd === '/more' ? {cursor: this.cursor} : value ? {searchTerm: value} : {}),
        });
        const baseLen = cmd === '/more' ? this.list.length : 0;
        this.list = cmd === '/more' ? [...this.list, ...r.data] : r.data;
        this.cursor = r.nextCursor ?? null;
        this.openInfoOverlay(
          'Threads',
          r.data.map((t: any, i: number) => `${baseLen + i + 1}. ${t.name ?? t.preview ?? t.id}  ${t.id}`).join('\n') +
            (r.nextCursor ? '\n\nUse /more for next page, or /resume <number>.' : '\n\nUse /resume <number> to open.'),
        );
        return;
      }
      if (cmd === '/resume') {
        if (!value) throw Error('/resume <number or thread id>');
        if (this.pending.length) throw Error('Resolve pending requests before switching threads.');
        const id = /^\d+$/.test(value) ? this.list[Number(value) - 1]?.id : value;
        if (!id) throw Error('Unknown thread number.');
        await this.openThread(id);
        return;
      }
      if (cmd === '/main') {
        if (!cloudRpc?.primary?.rootThreadId) throw Error('No cloud main conversation is connected.');
        await this.openThread(cloudRpc.primary.rootThreadId);
        return;
      }
      if (cmd === '/new') {
        if (this.pending.length) throw Error('Resolve pending requests before starting another thread.');
        const r: any = await backend!.threadStart({
          cwd: process.cwd(),
          ...(this.model ? {model: this.model} : {}),
          serviceName: option('--service') ?? 'codex_work_desktop',
        });
        this.historyCursor = null;
        this.tokenRate = undefined;
        this.roomCleanup?.();
        this.roomCleanup = null;
        this.view = {...initialView, threadId: r.thread.id};
        this.persistResumeState(false);
        this.onStateChanged(true);
        return;
      }
      if (cmd!.startsWith('/')) throw Error('Unknown command. Use /help.');
      if (this.pending.some(r => r.params.isBlocking !== false)) {
        throw Error('Answer or deny the pending request first.');
      }
      if (this.isMain()) {
        if (!this.mainSender || !this.mainSenders) throw Error('Main conversation is not ready.');
        if (this.sendUnknown) throw new SendOutcomeUnknownError();
        const options = {
          selfAccountUserId: this.mainSenders.selfAccountUserId,
          loadHistory: async () => {
            const page = await loadMainHistoryPage(authBackend!, {roomId: cloudRpc!.primary!.messagingRoomId!});
            return page.items;
          },
        };
        this.view = {...this.view, status: 'Sending'};
        this.onStateChanged();
        try {
          const message = await this.mainSender.send(raw, options);
          this.mainCanSend = true;
          this.view = {...mergeRoomRows(this.view, [message], this.mainSenders), status: 'Ready'};
          this.onStateChanged(true);
        } catch (e) {
          if (e instanceof SendOutcomeUnknownError) {
            this.sendUnknown = true;
            this.view = {...this.view, status: 'Send unconfirmed'};
            this.onStateChanged(true);
            throw new Error('Send unconfirmed. Use /sync to check; do not send the same message again.');
          }
          this.input = raw;
          this.inputCursor = raw.length;
          this.view = {...this.view, status: 'Ready'};
          this.onStateChanged(true);
          throw e;
        }
        return;
      }
      if (!backend!.activeThreadId) {
        const r: any = await backend!.threadStart({
          cwd: process.cwd(),
          ...(this.model ? {model: this.model} : {}),
          serviceName: option('--service') ?? 'codex_work_desktop',
        });
        this.view = {...this.view, threadId: r.thread.id};
      }
      if (backend!.activeTurnId) throw Error('Dot is working. Use Esc to interrupt before sending another message.');
      this.add('you', raw);
      await backend!.turnStart(raw, this.model ? {model: this.model} : {});
    } catch (e) {
      this.add('error', e instanceof Error ? e.message : String(e));
    } finally {
      this.lock = false;
      this.busy = false;
      this.onStateChanged(true);
    }
  }
}

new DotTuiApp().start();
