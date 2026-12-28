import { StringDecoder } from 'node:string_decoder';

export type Key =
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
  private timer?: NodeJS.Timeout;
  constructor(private emit: (key: Key) => void) {}

  push(chunk: Buffer) {
    clearTimeout(this.timer);
    this.pending += this.decoder.write(chunk);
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
      if (this.pending[0] === '\x1b') {
        if (/^\x1b(?:[O\[][0-9;?]*)?$/.test(this.pending)) {
          this.timer = setTimeout(() => this.flush(), 45);
          return;
        }
        const code = /^\x1b[O\[]([0-9;?]*[ -~])/.exec(this.pending);
        this.pending = this.pending.slice(code?.[0].length ?? 1);
        if (!code) this.emit('esc');
        else if (code[1] === '200~') this.pasting = true;
        else if (special[code[1]]) this.emit(special[code[1]]);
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
    const esc = this.pending === '\x1b';
    this.pending = '';
    if (esc) this.emit('esc');
  }
  dispose() {
    clearTimeout(this.timer);
  }
}
