import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DaemonLockError } from './daemon.js';
import { stateRootFromEnv } from './projects.js';
import { startServer, startupExitCode } from './server.js';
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
  const webRoot = process.env.GLASSPIPE_WEB_ROOT ? path.resolve(process.env.GLASSPIPE_WEB_ROOT) : defaultWebRoot();
  try {
    const running = await startServer({
      mode,
      // startServer validates host / port (loopback only in daemon mode) for every entry point.
      ...(process.env.HOST ? { host: process.env.HOST } : {}),
      ...(process.env.PORT ? { port: Number(process.env.PORT) } : {}),
      stateRoot: stateRootFromEnv(),
      webRoot,
      version: process.env.GLASSPIPE_VERSION_OVERRIDE || GLASSPIPE_VERSION,
      onDrained: () => process.exit(0),
      // A drain that could not finish keeps the process, its lock and its files.
      onDrainFailed: () => undefined,
    });
    const stop = () =>
      void (mode === 'legacy' ? running.close() : running.drain()).then(
        () => process.exit(0),
        (err) => console.error(`[daemon] shutdown did not complete: ${(err as Error).message}`),
      );
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (err) {
    const code = startupExitCode(err);
    if (err instanceof DaemonLockError || code === 2) console.error(`[daemon] ${(err as Error).message}`);
    else if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(`[daemon] port ${process.env.PORT ?? 3100} is already in use by another process; choose another with PORT / --port`);
    } else console.error('[daemon] startup failed:', err);
    process.exit(code);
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
