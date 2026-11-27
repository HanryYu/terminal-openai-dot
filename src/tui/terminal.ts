import {
  ALT_SCREEN_ENTER,
  ALT_SCREEN_EXIT,
  CURSOR_SHOW,
  KITTY_KB_DISABLE,
  KITTY_KB_ENABLE,
  MOUSE_DISABLE,
  PASTE_DISABLE,
  PASTE_ENABLE,
} from './ansi.js';
import {InputDecoder,type InputEvent,type FocusEvent} from './input.js';
import {FrameScheduler,ScreenRenderer,type RenderedFrame} from './renderer.js';

export type ProgressState = 'clear' | 'indeterminate' | 'attention' | 'error';

export class TerminalDriver {
  private readonly renderer = new ScreenRenderer();
  private readonly decoder = new InputDecoder();
  private readonly scheduler: FrameScheduler;
  private started = false;
  private stopped = false;
  private rawEnabled = false;
  private progressActive = false;
  private onFocusHandler?: (event: FocusEvent) => void;
  private onInputHandler?: (event: InputEvent) => void;
  private onResizeHandler?: (size: {columns: number; rows: number}) => void;
  private renderFn?: (size: {columns: number; rows: number}) => RenderedFrame;

  private readonly handleData = (chunk: string | Buffer) => {
    const text = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    const events = this.decoder.feed(text);
    for (const ev of events) {
      if (ev.type === 'focus') this.onFocusHandler?.(ev);
      else if (ev.type !== 'mouse' || this.options.mouse === true) this.onInputHandler?.(ev);
    }
  };

  private readonly handleResize = () => {
    this.renderer.reset();
    const size = this.size();
    this.onResizeHandler?.(size);
    this.requestRender(true);
  };

  private readonly handleExit = () => {
    this.stop();
  };

  constructor(
    private readonly stdin: NodeJS.ReadStream = process.stdin,
    private readonly stdout: NodeJS.WriteStream = process.stdout,
    private readonly options: {mouse?: boolean} = {},
  ) {
    this.scheduler = new FrameScheduler(() => this.paintNow(), 16);
  }

  size(): {columns: number; rows: number} {
    return {
      columns: this.stdout.columns ?? 80,
      rows: this.stdout.rows ?? 24,
    };
  }

  start(handlers: {
    render: (size: {columns: number; rows: number}) => RenderedFrame;
    onInput: (event: InputEvent) => void;
    onResize?: (size: {columns: number; rows: number}) => void;
    onFocus?: (event: FocusEvent) => void;
  }): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.renderFn = handlers.render;
    this.onInputHandler = handlers.onInput;
    this.onResizeHandler = handlers.onResize;
    this.onFocusHandler = handlers.onFocus;

    if (this.stdin.isTTY) {
      try {
        this.stdin.setRawMode(true);
        this.rawEnabled = true;
      } catch {
        this.rawEnabled = false;
      }
      this.stdin.setEncoding('utf8');
      this.stdin.resume();
      this.stdin.on('data', this.handleData);
    }

    if (this.stdout.isTTY) {
      this.stdout.write(ALT_SCREEN_ENTER + MOUSE_DISABLE + (this.options.mouse === true ? '\x1b[?1000h\x1b[?1006h' : '') + '\x1b[?1004h' + PASTE_ENABLE + KITTY_KB_ENABLE);
      this.stdout.on('resize', this.handleResize);
    }

    process.once('exit', this.handleExit);
    this.requestRender(true);
  }

  requestRender(immediate = false): void {
    if (!this.started || this.stopped) return;
    this.scheduler.request(immediate);
  }

  forceFullRedraw(): void {
    this.renderer.reset();
    this.requestRender(true);
  }

  setProgress(state: ProgressState): void {
    if (!this.stdout.isTTY || this.stopped) return;
    if (state === 'clear') {
      if (!this.progressActive) return;
      this.progressActive = false;
      this.stdout.write('\x1b]9;4;0;0\x07');
      return;
    }
    this.progressActive = true;
    const code = state === 'indeterminate' ? '3;0' : state === 'attention' ? '4;100' : '2;100';
    this.stdout.write(`\x1b]9;4;${code}\x07`);
  }

  private paintNow(): void {
    if (this.stopped || !this.renderFn) return;
    const size = this.size();
    const frame = this.renderFn(size);
    const output = this.renderer.diff(frame, size.columns, size.rows);
    if (output) {
      this.stdout.write(output);
    }
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.scheduler.cancel();
    process.off('exit', this.handleExit);

    if (this.stdin.isTTY) {
      this.stdin.off('data', this.handleData);
      if (this.rawEnabled) {
        try {
          this.stdin.setRawMode(false);
        } catch {
          // Ignore if tty already closed.
        }
        this.rawEnabled = false;
      }
      this.stdin.pause();
    }

    if (this.stdout.isTTY) {
      this.stdout.off('resize', this.handleResize);
      const clearProgress = this.progressActive ? '\x1b]9;4;0;0\x07' : '';
      this.progressActive = false;
      this.stdout.write(
        clearProgress + KITTY_KB_DISABLE + PASTE_DISABLE + '\x1b[?1004l' + MOUSE_DISABLE + CURSOR_SHOW + ALT_SCREEN_EXIT,
      );
    }
  }
}
