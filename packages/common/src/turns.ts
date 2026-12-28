export interface TurnsOptions {
  /** How many run at once. */
  size: number;
  /** How many more may wait for a turn; beyond that the answer is no at once. */
  waiting: number;
  /** How long one waits before giving up. */
  waitMs: number;
}

/**
 * A few at a time, the rest in line. Work that is heavy on memory or CPU keeps its cap, but a page
 * that asks for a dozen pictures at once gets them all a moment later instead of refusals.
 */
export class Turns {
  private running = 0;
  private readonly line: (() => void)[] = [];
  constructor(private readonly options: TurnsOptions) {}

  /**
   * Resolves to a function that ends the turn (safe to call twice), or to null when the line is
   * full, the wait is too long or `signal` says nobody is waiting for the answer any more.
   */
  take(signal?: AbortSignal): Promise<(() => void) | null> {
    if (signal?.aborted) return Promise.resolve(null);
    if (this.running < this.options.size) {
      this.running++;
      return Promise.resolve(this.turn());
    }
    if (this.line.length >= this.options.waiting) return Promise.resolve(null);
    return new Promise((resolve) => {
      const settle = (turn: (() => void) | null) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', leave);
        resolve(turn);
      };
      // The one ending its turn hands it over, so `running` does not change here.
      const next = () => settle(this.turn());
      const leave = () => {
        const at = this.line.indexOf(next);
        if (at < 0) return;
        this.line.splice(at, 1);
        settle(null);
      };
      const timer = setTimeout(leave, this.options.waitMs);
      signal?.addEventListener('abort', leave, { once: true });
      this.line.push(next);
    });
  }

  private turn() {
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      const next = this.line.shift();
      if (next) next();
      else this.running--;
    };
  }
}
