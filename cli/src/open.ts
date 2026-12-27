import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

export async function openUrl(url: string) {
  const override = process.env.GLASSPIPE_OPEN_CMD;
  const windows = process.platform === 'win32';
  // Avoid cmd /c: even with shell:false cmd would interpret metacharacters.
  const cmd =
    override ||
    (windows
      ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe')
      : process.platform === 'darwin'
        ? '/usr/bin/open'
        : 'xdg-open');
  const args = windows && !override ? ['url.dll,FileProtocolHandler', url] : [url];
  try {
    if (!override && process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY)
      throw new Error();
    await promisify(execFile)(cmd, args, { shell: false, timeout: 5000, windowsHide: true });
  } catch {
    console.error(`无法打开浏览器，请手动访问 ${url}`);
  }
}
