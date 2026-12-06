export type PriorityTier = 'P0' | 'P1' | 'P2' | 'P3';
export type PriorityLevel = PriorityTier | 'high' | 'normal';

interface QueuedTask<T> {
  priority: PriorityTier;
  seq: number;
  run: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (err: unknown) => void;
  signal?: AbortSignal;
  abortHandler?: () => void;
}

function normalizePriorityTier(priority?: PriorityLevel): PriorityTier {
  if (priority === 'P0' || priority === 'high') return 'P0';
  if (priority === 'P1') return 'P1';
  if (priority === 'P3') return 'P3';
  return 'P2';
}

/**
 * Concurrency- & capacity-bounded priority execution queue (`maxConcurrency = 5`, `maxQueueSize = 5` by default)
 * enforcing `P0 Owner > P1 Manager > P2 Staff > P3 Background` precedence and rejecting overflow with `QUEUE_FULL`.
 */
export class NexPilotPriorityQueue {
  private readonly maxConcurrency: number;
  private readonly maxQueueSize: number;
  private activeCount = 0;
  private seqCounter = 0;
  private readonly queues: Record<PriorityTier, Array<QueuedTask<unknown>>> = {
    P0: [],
    P1: [],
    P2: [],
    P3: [],
  };

  public constructor(maxConcurrency = 5, maxQueueSize = 5) {
    this.maxConcurrency = Math.max(1, Math.trunc(maxConcurrency));
    this.maxQueueSize = Math.max(0, Math.trunc(maxQueueSize));
  }

  private totalQueued(): number {
    return (
      this.queues.P0.length +
      this.queues.P1.length +
      this.queues.P2.length +
      this.queues.P3.length
    );
  }

  public canAccept(): boolean {
    return this.activeCount < this.maxConcurrency || this.totalQueued() < this.maxQueueSize;
  }

  public getStats(): {
    active: number;
    max_concurrency: number;
    queued_total: number;
    max_queue_size: number;
    queued_p0: number;
    queued_p1: number;
    queued_p2: number;
    queued_p3: number;
    queued_high: number;
    queued_normal: number;
  } {
    return {
      active: this.activeCount,
      max_concurrency: this.maxConcurrency,
      queued_total: this.totalQueued(),
      max_queue_size: this.maxQueueSize,
      queued_p0: this.queues.P0.length,
      queued_p1: this.queues.P1.length,
      queued_p2: this.queues.P2.length,
      queued_p3: this.queues.P3.length,
      queued_high: this.queues.P0.length + this.queues.P1.length,
      queued_normal: this.queues.P2.length + this.queues.P3.length,
    };
  }

  public enqueue<T>(
    run: () => Promise<T>,
    options?: { priority?: PriorityLevel; signal?: AbortSignal },
  ): Promise<T> {
    if (options?.signal?.aborted) {
      return Promise.reject(new Error('ABORTED: request cancelled while waiting in NexPilot queue'));
    }

    if (this.activeCount >= this.maxConcurrency && this.totalQueued() >= this.maxQueueSize) {
      return Promise.reject(
        new Error(
          `QUEUE_FULL: NexPilot priority queue is full (max ${this.maxQueueSize} waiting slots)`,
        ),
      );
    }

    const priority = normalizePriorityTier(options?.priority);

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

      this.queues[priority].push(task as QueuedTask<unknown>);
      this.pump();
    });
  }

  private removeTask(target: QueuedTask<unknown>): void {
    for (const tier of ['P0', 'P1', 'P2', 'P3'] as const) {
      const idx = this.queues[tier].indexOf(target);
      if (idx >= 0) {
        this.queues[tier].splice(idx, 1);
        return;
      }
    }
  }

  private popNextTask(): QueuedTask<unknown> | undefined {
    return (
      this.queues.P0.shift() ??
      this.queues.P1.shift() ??
      this.queues.P2.shift() ??
      this.queues.P3.shift()
    );
  }

  private pump(): void {
    while (this.activeCount < this.maxConcurrency) {
      const next = this.popNextTask();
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
