import { writeSync } from 'node:fs';
import { Client, LiveFeed } from './client.js';
import { Input } from './input.js';
import { State } from './state.js';
import { render } from './render.js';
import type { View } from './model.js';

interface Options {
  once?: boolean;
  view?: View;
  width?: number;
  height?: number;
}

export async function runTui(port: number, id: string, options: Options) {
  const api = new Client(port, id);
  const { stdin, stdout } = process;
  const size = () =>
    [options.width ?? (stdout.columns || 100), options.height ?? (stdout.rows || 30)] as const;
  try {
    const state = new State(await api.boards(), api, options.view);
    if (options.once) {
      // One frame: read the Git status (badge, card marks, workbench) before drawing.
      if (state.view === 'git') {
        // Entering the workbench and its first preview share one 5 s budget; whatever has not
        // arrived by then is drawn as loading and the frame says so.
        const started = Date.now();
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<'late'>((r) => (timer = setTimeout(() => r('late'), 5000)));
        const entered = await Promise.race([state.handle({ text: '4' }).then(() => 'ok' as const, () => 'ok' as const), late]);
        if (entered === 'ok') await state.settlePreview(Math.max(0, 5000 - (Date.now() - started)));
        clearTimeout(timer);
        if (entered === 'late' || state.previewPending) state.notice = 'Git 数据 5 秒内未全部读到，部分内容仍在读取';
      } else await state.refreshGit();
      stdout.write(render(state, ...size()).join('\n') + '\n');
      state.dispose();
      return;
    }
    let finish: () => void, fail: (e: unknown) => void;
    const done = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
    let closing = false,
      scheduled = false;
    const quit = () => {
      closing = true;
      finish();
    };
    const error = (e: unknown) => {
      closing = true;
      fail(e);
    };
    function draw() {
      scheduled = false;
      if (closing) return;
      try {
        const [w, h] = size();
        const lines = render(state, Math.min(w, stdout.columns || w), Math.min(h, stdout.rows || h), true);
        stdout.write('\x1b[H' + lines.map((row, i) => `\x1b[${i + 1};1H\x1b[2K${row}`).join(''));
      } catch (e) {
        error(e);
      }
    }
    function redraw() {
      if (!scheduled && !closing) {
        scheduled = true;
        setImmediate(draw);
      }
    }
    // Git status and previews arrive in the background: repaint when they land.
    state.changed = redraw;
    if (state.view === 'git') void state.handle({ text: '4' }).then(redraw, error);
    else void state.refreshGit().then(redraw);
    const feed = new LiveFeed(
      api,
      state.data,
      (data) => {
        try {
          state.update(data);
          redraw();
        } catch (e) {
          error(e);
        }
      },
      (ready) => {
        state.connected = ready;
        redraw();
      },
    );
    const input = new Input((key) => {
      if (closing) return;
      if (
        key === 'ctrl-c' ||
        (typeof key === 'object' && 'text' in key && !key.paste && key.text === 'q' && !state.editing)
      )
        return quit();
      void state.handle(key).then(redraw, error);
      redraw();
    });
    const read = (buf: Buffer) => {
      try {
        input.push(buf);
      } catch (e) {
        error(e);
      }
    };
    const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
    const wasRaw = stdin.isRaw;
    const leave = '\x1b[0m\x1b[?1006l\x1b[?1000l\x1b[?2004l\x1b[?25h\x1b[?1049l';
    // Fatal errors outside the awaited command path can bypass finally. Exit handlers
    // must be synchronous and the terminal may already have disconnected.
    function emergencyRestore() {
      try {
        stdin.setRawMode(wasRaw);
      } catch {}
      try {
        writeSync(stdout.fd, leave);
      } catch {}
    }
    try {
      process.once('exit', emergencyRestore);
      for (const signal of signals) process.on(signal, quit);
      process.on('SIGWINCH', redraw);
      stdout.on('resize', redraw).on('error', error);
      stdin.on('error', error).on('end', quit);
      stdout.write('\x1b[?1049h\x1b[?25l\x1b[?2004h\x1b[?1000h\x1b[?1006h\x1b[2J');
      stdin.setRawMode(true);
      stdin.on('data', read).resume();
      feed.start();
      draw();
      await done;
    } finally {
      closing = true;
      try {
        stdin.off('data', read).off('end', quit).off('error', error).pause();
        stdin.setRawMode(wasRaw);
      } finally {
        stdout.write(leave);
        process.off('exit', emergencyRestore);
        stdout.off('resize', redraw).off('error', error);
        process.off('SIGWINCH', redraw);
        for (const signal of signals) process.off(signal, quit);
        input.dispose();
        feed.close();
        state.changed = undefined;
        state.dispose();
      }
    }
  } finally {
    api.close();
  }
}
