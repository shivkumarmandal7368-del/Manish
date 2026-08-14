/** Serial ADB queue — user taps (priority 10) beat screenshots (priority 0). */

type Job<T> = {
  fn: () => Promise<T>;
  resolve: (v: T) => void;
  reject: (e: unknown) => void;
  priority: number;
};

let queue: Job<unknown>[] = [];
let running = false;
let streamPausedUntil = 0;

export function pauseStream(ms = 6000): void {
  streamPausedUntil = Date.now() + ms;
}

export function isStreamPaused(): boolean {
  return Date.now() < streamPausedUntil;
}

export function adbQueueSize(): number {
  return queue.length + (running ? 1 : 0);
}

function dropStreamJobs(): void {
  const kept: Job<unknown>[] = [];
  for (const job of queue) {
    if (job.priority === 0) {
      job.reject(new Error("skipped for user action"));
    } else {
      kept.push(job);
    }
  }
  queue = kept;
}

async function drain(): Promise<void> {
  if (running) return;
  running = true;
  try {
    while (queue.length > 0) {
      queue.sort((a, b) => b.priority - a.priority);
      const job = queue.shift()!;
      try {
        job.resolve(await job.fn());
      } catch (e) {
        job.reject(e);
      }
    }
  } finally {
    running = false;
    if (queue.length > 0) void drain();
  }
}

export function adbQueueRun<T>(fn: () => Promise<T>, priority = 5): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    queue.push({ fn, resolve, reject, priority });
    void drain();
  });
}

/** User tap / key / text — drop pending screenshots, pause stream. */
export function adbQueueUser<T>(fn: () => Promise<T>): Promise<T> {
  pauseStream(6000);
  dropStreamJobs();
  return adbQueueRun(fn, 10);
}

/** Live screenshot — skip when user just acted. */
export function adbQueueStream<T>(fn: () => Promise<T>): Promise<T | null> {
  if (isStreamPaused()) return Promise.resolve(null);
  return adbQueueRun(fn, 0);
}
