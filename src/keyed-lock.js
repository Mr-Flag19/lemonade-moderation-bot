/**
 * A tiny in-process mutex keyed by an arbitrary string. Used to serialize
 * "check the store, then act on what you saw" sequences that would
 * otherwise race across concurrent event handlers running in this same
 * event loop. The bot is a single Node.js process, so a plain in-memory
 * queue per key fully closes those races.
 *
 * Each call for a given key runs strictly after the previous one for that
 * same key has settled (resolved OR rejected); callers still get their own
 * call's real result/rejection back, this only affects ordering. The queue
 * entry for a key is dropped once nothing is waiting on it, so this never
 * accumulates memory for keys that go idle.
 */
const queues = new Map();

export function withKeyedLock(key, fn) {
  const previous = queues.get(key) ?? Promise.resolve();
  const run = previous.then(fn, fn);

  const settled = run.then(
    () => undefined,
    () => undefined,
  );
  queues.set(key, settled);
  void settled.then(() => {
    if (queues.get(key) === settled) queues.delete(key);
  });

  return run;
}
