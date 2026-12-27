import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, type RunningServer, type StartServerOptions } from './server.js';

export { ConfigError, resolveServerConfig, startServer, startupExitCode, type RunningServer, type StartServerOptions } from './server.js';
export { DaemonLockError } from './daemon.js';
export { GLASSPIPE_VERSION, PROTOCOL_VERSION, STATE_SCHEMA } from './version.js';

/**
 * Old entry point (`node server/dist/index.js`, `npm start --prefix server`). Importing it
 * never listens; run directly, it starts in legacy mode unless GLASSPIPE_MODE=daemon
 * (docs/CONTRACT.md §7.1.1). The daemon has its own runner, `main.ts`.
 */

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
}

async function runLegacy(): Promise<void> {
  let running: RunningServer;
  try {
    running = await startServer({ mode: 'legacy' });
  } catch (err) {
    const e = err as NodeJS.ErrnoException;
    if (e.code === 'EADDRINUSE') console.error(`[server] port ${process.env.PORT ?? 3100} is already in use. Stop the other process or set PORT.`);
    else console.error('[server] startup failed:', err);
    process.exit(1);
  }
  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[server] ${signal} received, shutting down`);
    const force = setTimeout(() => process.exit(1), 5000);
    force.unref();
    await running.close().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

if (isMain()) {
  if (process.env.GLASSPIPE_MODE === 'daemon') {
    const { runDaemon } = await import('./main.js');
    await runDaemon();
  } else {
    await runLegacy();
  }
}

export type { StartServerOptions as ServerOptions };
