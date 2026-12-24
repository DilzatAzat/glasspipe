/**
 * Minimal async mutex built on a promise chain. Every `run` call waits for the
 * previous one to settle, so read-modify-write sections never interleave.
 */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();

  run<T>(fn: () => Promise<T> | T): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Resolves once every queued task has settled. */
  idle(): Promise<void> {
    return this.tail.then(() => undefined);
  }
}
