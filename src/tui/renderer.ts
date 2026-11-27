import {
  CLEAR_LINE_RIGHT,
  CLEAR_SCREEN,
  CURSOR_HIDE,
  CURSOR_SHOW,
  RESET,
  SYNC_END,
  SYNC_START,
  moveTo,
} from './ansi.js';

export type CursorPosition = {
  /** 1-based terminal row */
  row: number;
  /** 1-based terminal column */
  col: number;
  /** Whether the real terminal hardware cursor should be visible (required for OS IME positioning). */
  visible: boolean;
};

export type RenderedFrame = {
  lines: string[];
  cursor: CursorPosition | null;
};

export class ScreenRenderer {
  private prevLines: string[] = [];
  private prevCols = 0;
  private prevRows = 0;
  private prevCursor: CursorPosition | null = null;

  reset(): void {
    this.prevLines = [];
    this.prevCols = 0;
    this.prevRows = 0;
    this.prevCursor = null;
  }

  diff(frame: RenderedFrame, cols: number, rows: number): string {
    const fullRedraw =
      this.prevLines.length === 0 || cols !== this.prevCols || rows !== this.prevRows;
    const maxRows = Math.min(rows, frame.lines.length);
    const prevCount = this.prevLines.length;
    const parts: string[] = [];

    if (fullRedraw) {
      parts.push(CLEAR_SCREEN);
      for (let r = 0; r < maxRows; r++) {
        const line = frame.lines[r] ?? '';
        parts.push(moveTo(r + 1, 1), line, RESET, CLEAR_LINE_RIGHT);
      }
    } else {
      const limit = Math.max(maxRows, Math.min(rows, prevCount));
      for (let r = 0; r < limit; r++) {
        const nextLine = r < maxRows ? (frame.lines[r] ?? '') : '';
        const prevLine = r < prevCount ? (this.prevLines[r] ?? '') : '';
        if (nextLine === prevLine) continue;
        parts.push(moveTo(r + 1, 1), nextLine, RESET, CLEAR_LINE_RIGHT);
      }
    }

    const cursorChanged =
      fullRedraw ||
      parts.length > 0 ||
      this.prevCursor?.row !== frame.cursor?.row ||
      this.prevCursor?.col !== frame.cursor?.col ||
      this.prevCursor?.visible !== frame.cursor?.visible;

    if (!parts.length && !cursorChanged) {
      return '';
    }

    let out = SYNC_START + CURSOR_HIDE + parts.join('');
    if (frame.cursor) {
      const clampedRow = Math.max(1, Math.min(rows, frame.cursor.row));
      const clampedCol = Math.max(1, Math.min(cols, frame.cursor.col));
      out += moveTo(clampedRow, clampedCol);
      if (frame.cursor.visible) {
        out += CURSOR_SHOW;
      }
    }
    out += SYNC_END;

    this.prevLines = frame.lines.slice(0, rows);
    this.prevCols = cols;
    this.prevRows = rows;
    this.prevCursor = frame.cursor ? {...frame.cursor} : null;
    return out;
  }
}

export class FrameScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPaintAt = 0;
  private dirty = false;

  constructor(
    private readonly onPaint: () => void,
    private readonly frameIntervalMs: number = 16,
  ) {}

  request(immediate = false): void {
    this.dirty = true;
    if (immediate) {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      this.flush();
      return;
    }
    if (this.timer) return;
    const elapsed = Date.now() - this.lastPaintAt;
    const delay = elapsed >= this.frameIntervalMs ? 0 : this.frameIntervalMs - elapsed;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, delay);
  }

  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    this.lastPaintAt = Date.now();
    this.onPaint();
  }

  cancel(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.dirty = false;
  }
}
