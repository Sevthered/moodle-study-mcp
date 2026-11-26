/**
 * Per-site politeness: at most `concurrency` requests in flight and at least `minIntervalMs`
 * between request starts.
 */
export class Limiter {
  private active = 0;
  private lastStart = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly concurrency = 2,
    private readonly minIntervalMs = 1000,
    private readonly now: () => number = Date.now,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await task();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }

  private async acquire(): Promise<void> {
    if (this.active >= this.concurrency) await new Promise<void>((r) => this.queue.push(r));
    this.active++;
    const wait = this.lastStart + this.minIntervalMs - this.now();
    this.lastStart = Math.max(this.now(), this.lastStart + this.minIntervalMs);
    if (wait > 0) await this.sleep(wait);
  }
}
