import {parseMouseEvents,type MouseEvent} from '../mouse.js';

export type KeyEvent = {
  type: 'key';
  name: string;
  text: string;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
};

export type PasteEvent = {
  type: 'paste';
  text: string;
};

export type MouseInputEvent = {
  type: 'mouse';
  events: MouseEvent[];
};

export type InputEvent = KeyEvent | PasteEvent | MouseInputEvent;
export type FocusEvent = {type: 'focus'; focused: boolean};
export type DecodedEvent = InputEvent | FocusEvent;

const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

function decodeCsiU(codepoint: number, modBits: number): KeyEvent {
  const mod = modBits > 0 ? modBits - 1 : 0;
  const shift = (mod & 1) !== 0;
  const meta = (mod & 2) !== 0;
  const ctrl = (mod & 4) !== 0;

  if (codepoint >= 57364 && codepoint <= 57367) return {type: 'key', name: `f${codepoint - 57363}`, text: '', ctrl, meta, shift};
  if (codepoint === 13) return {type: 'key', name: 'return', text: '', ctrl, meta, shift};
  if (codepoint === 9) return {type: 'key', name: 'tab', text: '', ctrl, meta, shift};
  if (codepoint === 27) return {type: 'key', name: 'escape', text: '', ctrl, meta, shift};
  if (codepoint === 127 || codepoint === 8) return {type: 'key', name: 'backspace', text: '', ctrl, meta, shift};
  if (codepoint >= 32 && codepoint <= 0x10ffff) {
    const ch = String.fromCodePoint(codepoint);
    const lower = ch.length === 1 ? ch.toLowerCase() : ch;
    return {
      type: 'key',
      name: ctrl || meta ? lower : ch,
      text: ctrl || meta ? '' : ch,
      ctrl,
      meta,
      shift: shift || (ch !== lower && /[A-Z]/.test(ch)),
    };
  }
  return {type: 'key', name: '', text: '', ctrl, meta, shift};
}

function decodeCsiSequence(seq: string): KeyEvent | null {
  // Kitty CSI-u: ESC [ <codepoint> [; <modifiers>] u
  const csiU = /^\x1b\[(\d+)(?:;(\d+))?u$/.exec(seq);
  if (csiU) {
    return decodeCsiU(Number(csiU[1]), csiU[2] ? Number(csiU[2]) : 1);
  }

  // Shift+Tab
  if (seq === '\x1b[Z') {
    return {type: 'key', name: 'tab', text: '', ctrl: false, meta: false, shift: true};
  }

  // Arrows, Home, End and F1–F4 with optional modifiers.

  const arrow = /^\x1b\[(?:1;(\d+))?([ABCDHFPQRS])$/.exec(seq);
  if (arrow) {
    const mod = arrow[1] ? Number(arrow[1]) - 1 : 0;
    const map: Record<string, string> = {
      A: 'up',
      B: 'down',
      C: 'right',
      D: 'left',
      H: 'home',
      F: 'end',
      P: 'f1',
      Q: 'f2',
      R: 'f3',
      S: 'f4',
    };
    return {
      type: 'key',
      name: map[arrow[2]!]!,
      text: '',
      ctrl: (mod & 4) !== 0,
      meta: (mod & 2) !== 0,
      shift: (mod & 1) !== 0,
    };
  }

  // Tilde keys: PgUp (5), PgDn (6), Delete (3), Home (1/7), End (4/8)
  const tilde = /^\x1b\[(\d+)(?:;(\d+))?~$/.exec(seq);
  if (tilde) {
    const code = Number(tilde[1]);
    const mod = tilde[2] ? Number(tilde[2]) - 1 : 0;
    const map: Record<number, string> = {
      1: 'home',
      3: 'delete',
      4: 'end',
      5: 'pageup',
      6: 'pagedown',
      7: 'home',
      8: 'end',
      11: 'f1',
      12: 'f2',
      13: 'f3',
      14: 'f4',
    };
    const name = map[code];
    if (!name) return null;
    return {
      type: 'key',
      name,
      text: '',
      ctrl: (mod & 4) !== 0,
      meta: (mod & 2) !== 0,
      shift: (mod & 1) !== 0,
    };
  }

  return null;
}

export class InputDecoder {
  private buffer = '';
  private inPaste = false;
  private pasteBuffer = '';

  feed(chunk: string): DecodedEvent[] {
    if (!chunk) return [];
    const events: DecodedEvent[] = [];
    this.buffer += chunk;

    while (this.buffer.length > 0) {
      if (this.inPaste) {
        const endIdx = this.buffer.indexOf(PASTE_END);
        if (endIdx < 0) {
          // Keep tail in case PASTE_END is split across chunks.
          const keep = Math.min(this.buffer.length, PASTE_END.length - 1);
          this.pasteBuffer += this.buffer.slice(0, this.buffer.length - keep);
          this.buffer = this.buffer.slice(this.buffer.length - keep);
          break;
        }
        this.pasteBuffer += this.buffer.slice(0, endIdx);
        this.buffer = this.buffer.slice(endIdx + PASTE_END.length);
        this.inPaste = false;
        const normalized = this.pasteBuffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
        this.pasteBuffer = '';
        if (normalized) events.push({type: 'paste', text: normalized});
        continue;
      }

      if (this.buffer.startsWith(PASTE_START)) {
        this.buffer = this.buffer.slice(PASTE_START.length);
        this.inPaste = true;
        this.pasteBuffer = '';
        continue;
      }

      if (this.buffer.startsWith('\x1b[I') || this.buffer.startsWith('\x1b[O')) {
        events.push({type: 'focus', focused: this.buffer[2] === 'I'});
        this.buffer = this.buffer.slice(3);
        continue;
      }

      // Check for SGR mouse sequence(s) at head
      if (this.buffer.startsWith('\x1b[<')) {
        const mouseMatch = /^(?:\x1b\[<\d+;\d+;\d+[Mm])+/.exec(this.buffer);
        if (mouseMatch) {
          const parsed = parseMouseEvents(mouseMatch[0]);
          if (parsed.length) events.push({type: 'mouse', events: parsed});
          this.buffer = this.buffer.slice(mouseMatch[0].length);
          continue;
        }
        if (this.buffer.length < 24) break;
      }

      if (this.buffer[0] === '\x1b') {
        if (this.buffer.length === 1) {
          events.push({type: 'key', name: 'escape', text: '', ctrl: false, meta: false, shift: false});
          this.buffer = '';
          break;
        }

        // Could be partial paste start
        if (PASTE_START.startsWith(this.buffer)) break;

        // SS3 sequences: ESC O H / F / A / B / C / D
        if (this.buffer[1] === 'O' && this.buffer.length >= 3) {
          const ss3Map: Record<string, string> = {A: 'up', B: 'down', C: 'right', D: 'left', H: 'home', F: 'end', P: 'f1', Q: 'f2', R: 'f3', S: 'f4'};
          const name = ss3Map[this.buffer[2]!];
          if (name) {
            events.push({type: 'key', name, text: '', ctrl: false, meta: false, shift: false});
          }
          this.buffer = this.buffer.slice(3);
          continue;
        }

        // CSI sequence: ESC [ ... finalByte
        if (this.buffer[1] === '[') {
          const csi = /^\x1b\[[0-?]*[ -/]*[@-~]/.exec(this.buffer);
          if (csi) {
            const key = decodeCsiSequence(csi[0]);
            if (key) events.push(key);
            this.buffer = this.buffer.slice(csi[0].length);
            continue;
          }
          if (this.buffer.length < 32) break;
          this.buffer = this.buffer.slice(2);
          continue;
        }

        // Alt+Enter or Alt+<char>
        const next = this.buffer[1]!;
        if (next === '\r' || next === '\n') {
          events.push({type: 'key', name: 'return', text: '', ctrl: false, meta: true, shift: false});
          this.buffer = this.buffer.slice(2);
          continue;
        }
        if (next === '\x7f' || next === '\b') {
          events.push({type: 'key', name: 'backspace', text: '', ctrl: false, meta: true, shift: false});
          this.buffer = this.buffer.slice(2);
          continue;
        }
        const cp = this.buffer.codePointAt(1)!;
        const chLen = cp > 0xffff ? 2 : 1;
        const ch = this.buffer.slice(1, 1 + chLen);
        events.push({type: 'key', name: ch.toLowerCase(), text: '', ctrl: false, meta: true, shift: false});
        this.buffer = this.buffer.slice(1 + chLen);
        continue;
      }

      const code = this.buffer.charCodeAt(0);
      if (code === 13) {
        events.push({type: 'key', name: 'return', text: '', ctrl: false, meta: false, shift: false});
        this.buffer = this.buffer.slice(this.buffer[1] === '\n' ? 2 : 1);
        continue;
      }
      if (code === 10) {
        events.push({type: 'key', name: 'return', text: '', ctrl: false, meta: false, shift: false});
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (code === 9) {
        events.push({type: 'key', name: 'tab', text: '', ctrl: false, meta: false, shift: false});
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (code === 127 || code === 8) {
        events.push({type: 'key', name: 'backspace', text: '', ctrl: false, meta: false, shift: false});
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (code >= 1 && code <= 26) {
        const letter = String.fromCharCode(code + 96);
        events.push({type: 'key', name: letter, text: '', ctrl: true, meta: false, shift: false});
        this.buffer = this.buffer.slice(1);
        continue;
      }
      if (code < 32) {
        this.buffer = this.buffer.slice(1);
        continue;
      }

      // Batch consecutive printable UTF-8 / CJK / IME characters into one text event.
      let end = 0;
      while (end < this.buffer.length) {
        const c = this.buffer.charCodeAt(end);
        if (c < 32 || c === 127) break;
        end++;
      }
      const text = this.buffer.slice(0, end);
      this.buffer = this.buffer.slice(end);
      if (text) {
        events.push({
          type: 'key',
          name: text.length === 1 ? text : '',
          text,
          ctrl: false,
          meta: false,
          shift: text.length === 1 && /[A-Z]/.test(text),
        });
      }
    }

    return events;
  }
}
