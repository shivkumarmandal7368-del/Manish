/** Serialize ADB ops — one at a time, no overlap (remote VPS ADB). */

let chain: Promise<void> = Promise.resolve();
let pending = 0;
let busy = false;

export function adbQueueSize(): number {
  return pending;
}

export function adbQueueBusy(): boolean {
  return busy;
}

export function adbQueueRun<T>(fn: () => Promise<T>): Promise<T> {
  pending += 1;
  const run = chain.then(async () => {
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
      pending = Math.max(0, pending - 1);
    }
  });
  chain = run.then(() => undefined, () => undefined);
  return run;
}

/** Return immediately; work runs in background queue. */
export function adbQueueFire(fn: () => Promise<void>): void {
  void adbQueueRun(fn);
}
