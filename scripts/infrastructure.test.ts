import { describe, expect, it } from 'vitest';
// @ts-expect-error The shared CLI runner is a native ESM module.
import { composeTimeoutMs, run } from './infrastructure.mjs';

describe('Docker Compose timeouts', () => {
  it('allows a cold MinIO build on Actions without extending local startup or cleanup', () => {
    expect(composeTimeoutMs('up', 'true')).toBe(900_000);
    expect(composeTimeoutMs('up', 'false')).toBe(300_000);
    expect(composeTimeoutMs('down', 'true')).toBe(300_000);
    expect(composeTimeoutMs('stop', 'true')).toBe(300_000);
  });

  it('distinguishes a timeout from an independent exit 130', async () => {
    await expect(
      run(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 100 }),
    ).rejects.toThrow('quá thời gian chờ (100 ms)');
    await expect(
      run(process.execPath, ['-e', 'process.exit(130)'], { timeout: 3000 }),
    ).rejects.toThrow('thất bại (130)');
  });
});
