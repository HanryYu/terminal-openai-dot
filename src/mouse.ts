export type MouseButton = 'left' | 'middle' | 'right' | 'up' | 'down' | 'none';

export type MouseEvent = {
  kind: 'press' | 'release' | 'wheel' | 'move';
  button: MouseButton;
  col: number;
  row: number;
  shift: boolean;
  meta: boolean;
  ctrl: boolean;
};

const SGR_MOUSE_GLOBAL = /(?:\x1b)?\[<(\d+);(\d+);(\d+)([Mm])/g;
const SGR_MOUSE_ONLY = /^(?:(?:\x1b)?\[<\d+;\d+;\d+[Mm])+$/;

export function isMouseSequence(input: string): boolean {
  return input.length > 0 && SGR_MOUSE_ONLY.test(input);
}

export function parseMouseEvents(input: string): MouseEvent[] {
  const events: MouseEvent[] = [];
  SGR_MOUSE_GLOBAL.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SGR_MOUSE_GLOBAL.exec(input)) !== null) {
    const code = Number(match[1]);
    const col = Number(match[2]);
    const row = Number(match[3]);
    const terminator = match[4];
    const shift = (code & 4) !== 0;
    const meta = (code & 8) !== 0;
    const ctrl = (code & 16) !== 0;
    const isMotion = (code & 32) !== 0;
    const isWheel = (code & 64) !== 0;

    if (isWheel) {
      const dir = code & 3;
      if (dir === 0 || dir === 1) {
        events.push({
          kind: 'wheel',
          button: dir === 0 ? 'up' : 'down',
          col,
          row,
          shift,
          meta,
          ctrl,
        });
      }
      continue;
    }

    if (isMotion) {
      events.push({kind: 'move', button: 'none', col, row, shift, meta, ctrl});
      continue;
    }

    const low = code & 3;
    const button: MouseButton = low === 0 ? 'left' : low === 1 ? 'middle' : low === 2 ? 'right' : 'none';
    events.push({
      kind: terminator === 'm' ? 'release' : 'press',
      button,
      col,
      row,
      shift,
      meta,
      ctrl,
    });
  }
  return events;
}

export class ScrollSmoother {
  private lastAt = 0;
  private lastDir = 0;
  private streak = 0;

  step(direction: 1 | -1, now: number = Date.now()): number {
    const dt = now - this.lastAt;
    if (this.lastDir === direction && dt <= 160) {
      this.streak = Math.min(this.streak + 1, 10);
    } else if (this.lastDir === direction && dt <= 320) {
      this.streak = Math.max(1, this.streak - 1);
    } else {
      this.streak = 0;
    }
    this.lastAt = now;
    this.lastDir = direction;

    const magnitude = this.streak <= 1 ? 1 : this.streak <= 3 ? 2 : this.streak <= 6 ? 3 : 5;
    return direction * magnitude;
  }

  reset(): void {
    this.lastAt = 0;
    this.lastDir = 0;
    this.streak = 0;
  }
}
