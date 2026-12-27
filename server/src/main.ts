import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DaemonLockError } from './daemon.js';
import { assertLoopbackBind } from './httpPolicy.js';
import { stateRootFromEnv } from './projects.js';
import { startServer } from './server.js';
import { GLASSPIPE_VERSION } from './version.js';

/**
 * Standalone daemon runner (docs/CONTRACT.md §7.1.1): `node server/dist/main.js`.
 *
 * Environment: PORT (default 3100), HOST (loopback only), PIPELINE_STATE_DIR,
 * GLASSPIPE_WEB_ROOT (default: the web build next to this package), GLASSPIPE_DEV_ORIGINS,
 * PIPELINE_PROJECT_DIR (optional explicit startup directory), GLASSPIPE_VERSION_OVERRIDE.
 * GLASSPIPE_MODE defaults to "daemon"; "legacy" runs the old single-active server.
 *
 * Exit codes follow §7.3: 4 instance / port conflict, 7 startup failure.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Web build resolved relative to this file, never the process cwd. */
export function defaultWebRoot(): string | null {
  const candidates = [path.resolve(HERE, '..', 'web'), path.resolve(HERE, '..', '..', 'web', 'dist')];
  return candidates.find((c) => existsSync(path.join(c, 'index.html'))) ?? null;
}

export async function runDaemon(): Promise<void> {
  const mode = process.env.GLASSPIPE_MODE === 'legacy' ? 'legacy' : 'daemon';
  const host = process.env.HOST || '127.0.0.1';
  try {
    if (mode === 'daemon') assertLoopbackBind(host);
  } catch (err) {
    console.error(`[daemon] ${(err as Error).message}`);
    process.exit(2);
  }
  const webRoot = process.env.GLASSPIPE_WEB_ROOT ? path.resolve(process.env.GLASSPIPE_WEB_ROOT) : defaultWebRoot();
  try {
    const running = await startServer({
      mode,
      host,
      port: process.env.PORT ? Number(process.env.PORT) : 3100,
      stateRoot: stateRootFromEnv(),
      webRoot,
      version: process.env.GLASSPIPE_VERSION_OVERRIDE || GLASSPIPE_VERSION,
      onDrained: () => process.exit(0),
    });
    if (mode === 'legacy') {
      const stop = () => void running.close().finally(() => process.exit(0));
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    } else {
      const stop = () => void running.drain().finally(() => process.exit(0));
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    }
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (err instanceof DaemonLockError) {
      console.error(`[daemon] ${err.message}`);
      process.exit(4);
    }
    if (e.code === 'EADDRINUSE') {
      console.error(`[daemon] port ${process.env.PORT ?? 3100} is already in use by another process; choose another with PORT / --port`);
      process.exit(4);
    }
    console.error('[daemon] startup failed:', err);
    process.exit(7);
  }
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) await runDaemon();
