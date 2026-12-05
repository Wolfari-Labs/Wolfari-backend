import { describe, it, expect, vi } from 'vitest';
import { DSS_POLICY } from '@wolfari/dss-core';
import { SearchPool } from './search-pool';

describe('Travel preview admission', () => {
  it('limits running and queued requests, times out waiters and accepts work after a release', async () => {
    vi.useFakeTimers();
    const pool = new SearchPool(),
      controller = new AbortController();
    let release!: () => void;
    const first = pool.run(
      controller.signal,
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const calls = Array.from({ length: DSS_POLICY.queue }, () =>
      pool.run(controller.signal, async () => 42).catch((e: Error) => e.message),
    );
    try {
      await expect(pool.run(controller.signal, async () => 0)).rejects.toThrow('DSS_QUEUE_FULL');
      await vi.advanceTimersByTimeAsync(DSS_POLICY.queueWaitMs);
      expect(await Promise.all(calls)).toEqual(Array(DSS_POLICY.queue).fill('DSS_QUEUE_FULL'));
      release();
      await first;
      await expect(pool.run(controller.signal, async () => 7)).resolves.toBe(7);
    } finally {
      release();
      await pool.close();
      vi.useRealTimers();
    }
  });
  it('removes cancelled requests before handing off admission', async () => {
    const pool = new SearchPool();
    const signal = new AbortController().signal,
      cancelled = new AbortController();
    let release!: () => void;
    const first = pool.run(
      signal,
      () =>
        new Promise<void>((r) => {
          release = r;
        }),
    );
    const blocked = pool.run(cancelled.signal, async () => {
      throw Error('unexpected execution');
    });
    const next = pool.run(signal, async () => 17);
    cancelled.abort();
    await expect(blocked).rejects.toThrow('CANCELLED');
    release();
    await first;
    expect(await next).toBe(17);
    await pool.close();
  });
});
