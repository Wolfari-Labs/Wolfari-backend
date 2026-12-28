import { afterEach, describe, expect, it, vi } from 'vitest';
import { Turns } from './turns';

afterEach(() => vi.useRealTimers());

describe('turns', () => {
  it('serves a burst in order without ever running more than its size', async () => {
    const turns = new Turns({ size: 2, waiting: 20, waitMs: 1000 });
    const served: number[] = [];
    let running = 0;
    let most = 0;
    await Promise.all(
      Array.from({ length: 12 }, async (_, index) => {
        const end = await turns.take();
        most = Math.max(most, ++running);
        served.push(index);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running--;
        end!();
      }),
    );
    expect(served).toEqual(Array.from({ length: 12 }, (_, index) => index));
    expect(most).toBe(2);
  });

  it('refuses at once when the line is full and gives up after the wait', async () => {
    vi.useFakeTimers();
    const turns = new Turns({ size: 1, waiting: 1, waitMs: 500 });
    const end = await turns.take();
    const waiting = turns.take();
    expect(await turns.take()).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(await waiting).toBeNull();
    end!();
    expect(await turns.take()).not.toBeNull();
  });

  it('passes over someone who left and frees a turn only once', async () => {
    const turns = new Turns({ size: 1, waiting: 5, waitMs: 1000 });
    const end = await turns.take();
    const gone = new AbortController();
    const left = turns.take(gone.signal);
    const next = turns.take();
    gone.abort();
    expect(await left).toBeNull();
    expect(await turns.take(gone.signal)).toBeNull();
    end!();
    end!();
    const second = await next;
    expect(second).not.toBeNull();
    let third: unknown = 'waiting';
    void turns.take().then((turn) => (third = turn));
    await Promise.resolve();
    expect(third).toBe('waiting');
    second!();
    await vi.waitFor(() => expect(third).toBeTypeOf('function'));
  });
});
