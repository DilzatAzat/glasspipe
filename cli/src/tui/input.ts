import { StringDecoder } from 'node:string_decoder';

const mouseActions = {
  '0': 'click',
  '64': 'wheelUp',
  '65': 'wheelDown',
  '66': 'wheelLeft',
  '67': 'wheelRight',
  '68': 'wheelLeft',
  '69': 'wheelRight',
} as const;
export type Mouse = {
  kind: 'mouse';
  action: (typeof mouseActions)[keyof typeof mouseActions];
  col: number;
  row: number;
};
export type Key =
  | Mouse
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'esc'
  | 'ctrl-c'
  | 'tab'
  | 'enter'
  | 'backspace'
  | 'pageUp'
  | 'pageDown'
  | { text: string; paste?: boolean };
const special: Record<string, Key> = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left',
  '5~': 'pageUp',
  '6~': 'pageDown',
  '\x03': 'ctrl-c',
  '\t': 'tab',
  '\r': 'enter',
  '\n': 'enter',
  '\x7f': 'backspace',
  '\b': 'backspace',
};

// A read need not end at a UTF-8, key, or bracketed-paste boundary.
export class Input {
  private decoder = new StringDecoder('utf8');
  private pending = '';
  private pasting = false;
  private inString = false;
  private x10Bytes = 0;
  private timer?: NodeJS.Timeout;
  constructor(private emit: (key: Key) => void) {}

  push(chunk: Buffer) {
    clearTimeout(this.timer);
    // Stop decoding at a possible X10 prefix. Cb/Cx/Cy are three raw bytes,
    // not three UTF-8 characters. Only the CSI parser can arm this skip (not paste/OSC).
    while (chunk.length) {
      if (this.x10Bytes) {
        const n = Math.min(chunk.length, this.x10Bytes);
        this.x10Bytes -= n;
        chunk = chunk.subarray(n);
        continue;
      }
      const start = chunk.indexOf('\x1b[M');
      let end = start < 0 ? chunk.length : start + 3;
      if (this.pending === '\x1b[' && chunk.indexOf('M') === 0) end = 1;
      if (this.pending === '\x1b' && chunk.indexOf('[M') === 0) end = 2;
      this.pending += this.decoder.write(chunk.subarray(0, end));
      chunk = chunk.subarray(end);
      this.consume();
    }
    if (this.x10Bytes || (!this.inString && !this.pasting && this.pending === '\x1b'))
      this.timer = setTimeout(() => this.flush(), 45);
  }

  private consume() {
    while (this.pending) {
      if (this.pasting) {
        const end = this.pending.indexOf('\x1b[201~');
        if (end < 0) {
          if (this.pending.includes('\x03')) this.emit('ctrl-c');
          return;
        }
        this.emit({ text: this.pending.slice(0, end).replace(/[\x00-\x1f\x7f]+/g, ' '), paste: true });
        this.pending = this.pending.slice(end + 6);
        this.pasting = false;
        continue;
      }
      // OSC and DCS replies may span reads. Discard the payload as it arrives,
      // keeping only a possible split ST (ESC followed by a backslash).
      if (this.inString) {
        const end = /[\x07\x03]|\x1b\\/.exec(this.pending);
        if (!end) {
          this.pending = this.pending.endsWith('\x1b') ? '\x1b' : '';
          return;
        }
        this.pending = this.pending.slice(end.index + end[0].length);
        this.inString = false;
        if (end[0] === '\x03') this.emit('ctrl-c');
        continue;
      }
      if (this.pending === '\x1b') return;
      const stringStart = /^\x1b[P\]]/.exec(this.pending);
      if (stringStart) {
        this.pending = this.pending.slice(stringStart[0].length);
        this.inString = true;
        continue;
      }
      // Consume a whole ECMA-48 sequence, including private parameters and
      // intermediates. Only dispatch exact known keys (also accept SS3 arrows).
      const csi = /^\x1b[O\[]([\x30-\x3f]*[\x20-\x2f]*)([\x40-\x7e])?/.exec(this.pending);
      if (csi) {
        if (!csi[2] && csi[0].length === this.pending.length) return;
        this.pending = this.pending.slice(csi[0].length);
        if (!csi[2]) continue;
        if (csi[0] === '\x1b[M') {
          this.x10Bytes = 3;
          return;
        }
        const code = csi[1] + csi[2];
        const mouse = /^<(0|6[4-9]);(\d+);(\d+)M$/.exec(code);
        if (mouse && !csi[0].startsWith('\x1bO')) {
          const col = Number(mouse[2]),
            row = Number(mouse[3]);
          if (Number.isSafeInteger(col) && Number.isSafeInteger(row) && col > 0 && row > 0) {
            this.emit({
              kind: 'mouse',
              action: mouseActions[mouse[1] as keyof typeof mouseActions],
              col: col - 1,
              row: row - 1,
            });
          }
        } else if (code === '200~') this.pasting = true;
        else if (special[code]) this.emit(special[code]);
        continue;
      }
      if (this.pending[0] === '\x1b') {
        // A printable Meta chord is one unsupported key, not Esc plus a command.
        const next = String.fromCodePoint(this.pending.codePointAt(1)!);
        if (next >= ' ' && next !== '\x7f') this.pending = this.pending.slice(1 + next.length);
        else {
          this.pending = this.pending.slice(1);
          this.emit('esc');
        }
        continue;
      }
      const char = String.fromCodePoint(this.pending.codePointAt(0)!);
      this.pending = this.pending.slice(char.length);
      if (char === '\r' && this.pending.startsWith('\n')) this.pending = this.pending.slice(1);
      if (char < ' ' || char === '\x7f') {
        if (special[char]) this.emit(special[char]);
      } else this.emit({ text: char });
    }
  }

  flush() {
    clearTimeout(this.timer);
    this.x10Bytes = 0;
    const esc = this.pending === '\x1b';
    this.pending = '';
    if (esc) this.emit('esc');
  }
  dispose() {
    clearTimeout(this.timer);
  }
}
