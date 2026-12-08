/**
 * A few things at a time, the rest in a short line (ADR 0024): however many links are posted,
 * the API has at most `concurrency` requests out on the web, and a line that is full takes no
 * more. In memory, so a restart forgets the line; what was in it is picked up by the caller's
 * own retry.
 */
export class WorkQueue {
  private running = 0;
  private readonly waiting: (() => Promise<void>)[] = [];

  constructor(
    private readonly concurrency: number,
    private readonly capacity: number,
  ) {}

  /** Runs `work` now or when a place is free; false when the line is full and it was not taken. */
  add(work: () => Promise<void>): boolean {
    if (this.running < this.concurrency) {
      this.start(work);
      return true;
    }
    if (this.waiting.length >= this.capacity) return false;
    this.waiting.push(work);
    return true;
  }

  /** Resolves once nothing runs and nothing waits (tests, shutdown). */
  async idle(): Promise<void> {
    while (this.running > 0 || this.waiting.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- polling until the line is empty
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  private start(work: () => Promise<void>): void {
    this.running += 1;
    // `work` is the caller's and never rejects by contract; were it to, the line still moves.
    void work()
      .catch(() => undefined)
      .finally(() => {
        this.running -= 1;
        const next = this.waiting.shift();
        if (next) this.start(next);
      });
  }
}
