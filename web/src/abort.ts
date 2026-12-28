// AbortSignal.any ships in Chromium 116; VS Code 1.85 webviews run Chromium 114.
type AnySignal = (signals: AbortSignal[]) => AbortSignal

/**
 * Signal that aborts when either input aborts. Call `release` once the work is done
 * so the fallback does not keep listeners on long-lived signals.
 */
export function mergeSignals(
  a: AbortSignal,
  b: AbortSignal,
  native: AnySignal | undefined = (AbortSignal as { any?: AnySignal }).any,
): { signal: AbortSignal; release: () => void } {
  if (typeof native === 'function') return { signal: native.call(AbortSignal, [a, b]), release: () => {} }
  const controller = new AbortController()
  const first = a.aborted ? a : b.aborted ? b : undefined
  if (first) {
    controller.abort(first.reason)
    return { signal: controller.signal, release: () => {} }
  }
  const onA = () => forward(a)
  const onB = () => forward(b)
  function release() {
    a.removeEventListener('abort', onA)
    b.removeEventListener('abort', onB)
  }
  function forward(source: AbortSignal) {
    release()
    controller.abort(source.reason)
  }
  a.addEventListener('abort', onA, { once: true })
  b.addEventListener('abort', onB, { once: true })
  return { signal: controller.signal, release }
}
