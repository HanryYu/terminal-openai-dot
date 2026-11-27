// Offline visual fixture: consecutive messages, no authentication or network.
import {messageLines, chromeRowCount} from '../src/chat-screen.js';
import type {Row} from '../src/state.js';
import {DEFAULT_UI_CONFIG} from '../src/ui-config.js';
import {TerminalDriver} from '../src/tui/terminal.js';
import {renderAppFrame} from '../src/tui/widgets.js';

const rows: Row[] = [
  {id: 'sample-user', kind: 'you', text: '同步一下任务进展。'},
  {id: 'sample-first', kind: 'assistant', text: '第一条消息：检查已完成。\n- 发现两个需要处理的问题。'},
  {id: 'sample-second', kind: 'assistant', text: '第二条消息：问题已经修复。\n下一步运行验证。'},
  {id: 'sample-third', kind: 'assistant', text: '第三条消息：验证通过，可以继续。'},
];
const driver = new TerminalDriver();
driver.start({
  render: ({columns, rows: height}) => renderAppFrame({
    columns, rows: height, lines: messageLines(rows, Math.min(columns - 2, 100)),
    offset: 0, rowBudget: height - 2 - chromeRowCount('claude'),
    input: '', inputCursor: 0, secret: false, busy: false, placeholder: 'Message Dot',
    status: 'Ready', title: 'Dot · Demo', pendingCount: 0,
    uiConfig: {...DEFAULT_UI_CONFIG, panel: 'off'},
  }),
  onInput: event => {
    if (event.type === 'key' && event.ctrl && event.name === 'c') { driver.stop(); process.exit(0); }
  },
});
process.once('SIGTERM', () => { driver.stop(); process.exit(0); });
