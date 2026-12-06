export type PriorityLevel = 'high' | 'normal';

interface QueuedTask<T> {
  priority: PriorityLevel;
  seq: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  abortHandler?: () => void;
}

/**
 * Concurrency-bounded priority execution queue (`maxConcurrency = 5` by default)
 * ensuring Owner requests take precedence without starving background staff turns.
 */
export class NexPilotPriorityQueue {
  private readonly maxConcurrency: number;
  private activeCount = 0;
  private seqCounter = 0;
  private readonly highQueue: Array<QueuedTask<unknown>> = [];
  private readonly normalQueue: Array<QueuedTask<unknown>> = [];

  public constructor(maxConcurrency = 5) {
    this.maxConcurrency = Math.max(1, Math.trunc(maxConcurrency));
  }

  public getStats(): { active: number; queued_high: number; queued_normal: number; max_concurrency: number } {
    return {
      active: this.activeCount,
      queued_high: this.highQueue.length,
      queued_normal: this.normalQueue.length,
      max_concurrency: this.maxConcurrency,
    };
  }

  public enqueue<T>(
    run: () => Promise<T>,
    options?: { priority?: PriorityLevel; signal?: AbortSignal },
  ): Promise<T> {
    if (options?.signal?.aborted) {
      return Promise.reject(new Error('ABORTED: request cancelled while waiting in NexPilot queue'));
    }

    const priority: PriorityLevel = options?.priority === 'high' ? 'high' : 'normal';

    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask<T> = {
        priority,
        seq: this.seqCounter++,
        run,
        resolve,
        reject,
        signal: options?.signal,
      };

      if (options?.signal) {
        const onAbort = (): void => {
          this.removeTask(task as QueuedTask<unknown>);
          reject(new Error('ABORTED: request cancelled while queued'));
        };
        task.abortHandler = onAbort;
        options.signal.addEventListener('abort', onAbort, { once: true });
      }

      if (priority === 'high') {
        this.highQueue.push(task as QueuedTask<unknown>);
      } else {
        this.normalQueue.push(task as QueuedTask<unknown>);
      }

      this.pump();
    });
  }

  private removeTask(target: QueuedTask<unknown>): void {
    const idxH = this.highQueue.indexOf(target);
    if (idxH >= 0) {
      this.highQueue.splice(idxH, 1);
      return;
    }
    const idxN = this.normalQueue.indexOf(target);
    if (idxN >= 0) {
      this.normalQueue.splice(idxN, 1);
    }
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency) {
      const next = this.highQueue.shift() ?? this.normalQueue.shift();
      if (!next) {
        return;
      }
      if (next.signal && next.abortHandler) {
        next.signal.removeEventListener('abort', next.abortHandler);
      }
      if (next.signal?.aborted) {
        next.reject(new Error('ABORTED: request cancelled before execution'));
        continue;
      }
      this.activeCount += 1;
      Promise.resolve()
        .then(() => next.run())
        .then(
          (val) => next.resolve(val),
          (err) => next.reject(err),
        )
        .finally(() => {
          this.activeCount = Math.max(0, this.activeCount - 1);
          this.pump();
        });
    }
  }
}
