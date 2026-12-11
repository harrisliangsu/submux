// Per-key asynchronous mutex with optional acquisition and lease timeouts.

export class AsyncKeyedMutex {
  constructor() {
    this.locks = new Map();
  }

  async acquire(key, timeoutMs) {
    while (this.locks.has(key)) {
      const existing = this.locks.get(key);
      if (timeoutMs !== undefined) {
        let timer;
        const timedOut = await Promise.race([
          existing.promise.then(() => false),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(true), timeoutMs);
          })
        ]);
        clearTimeout(timer);
        if (timedOut) {
          throw new Error(`Mutex acquire timed out for key "${key}"`);
        }
      } else {
        await existing.promise;
      }
    }

    let releaseFn;
    const promise = new Promise((resolve) => {
      releaseFn = resolve;
    });
    this.locks.set(key, { promise, release: releaseFn });

    return () => {
      const current = this.locks.get(key);
      this.locks.delete(key);
      if (current) current.release();
    };
  }

  async withLock(key, fn, options = {}) {
    const release = await this.acquire(key, options.acquireTimeoutMs);
    try {
      if (options.leaseTimeoutMs !== undefined) {
        let timer;
        return await Promise.race([
          fn(),
          new Promise((_, reject) => {
            timer = setTimeout(() => {
              release();
              reject(new Error(`Lease timed out for key "${key}"`));
            }, options.leaseTimeoutMs);
          })
        ]).finally(() => clearTimeout(timer));
      }
      return await fn();
    } finally {
      release();
    }
  }
}
