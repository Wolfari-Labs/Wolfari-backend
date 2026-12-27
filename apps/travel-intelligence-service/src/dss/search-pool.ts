import { Worker } from 'node:worker_threads';
import {
  DSS_POLICY,
  type AssignInput,
  type AssignOutput,
  type EngineDay,
  type SearchResult,
} from '@wolfari/dss-core';
import type { SearchReply } from './search-worker';

interface Waiter {
  start(): void;
  cancel(): void;
}

export class SearchPool {
  private readonly waiting = new Set<Waiter>();
  private busy = false;
  private closed = false;
  private worker?: Worker;

  // Held only while the worker searches. Waiting for the catalogue or the router is not a reason
  // to turn other groups away.
  async run<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    if (this.closed || signal.aborted) throw Error('CANCELLED');
    if (this.busy) {
      if (this.waiting.size >= DSS_POLICY.queue) throw Error('DSS_QUEUE_FULL');
      await new Promise<void>((resolve, reject) => {
        const dispose = () => {
          this.waiting.delete(waiter);
          signal.removeEventListener('abort', waiter.cancel);
          clearTimeout(timer);
        };
        const waiter: Waiter = {
          start: () => {
            dispose();
            resolve();
          },
          cancel: () => {
            dispose();
            reject(Error('CANCELLED'));
          },
        };
        const timer = setTimeout(() => {
          dispose();
          reject(Error('DSS_QUEUE_FULL'));
        }, DSS_POLICY.queueWaitMs);
        this.waiting.add(waiter);
        signal.addEventListener('abort', waiter.cancel, { once: true });
      });
    }
    this.busy = true;
    try {
      if (signal.aborted || this.closed) throw Error('CANCELLED');
      return await task();
    } finally {
      const next = this.waiting.values().next().value;
      if (next) next.start();
      else this.busy = false;
    }
  }
  async search(
    days: EngineDay[],
    deadlineMs: number,
    signal: AbortSignal,
  ): Promise<SearchResult[]> {
    const reply = await this.dispatch({ days, deadlineMs }, signal);
    if (!('results' in reply)) throw Error('DSS_SEARCH_FAILED');
    return reply.results;
  }
  async assign(trip: AssignInput, deadlineMs: number, signal: AbortSignal): Promise<AssignOutput> {
    const reply = await this.dispatch({ trip, deadlineMs }, signal);
    if (!('assigned' in reply)) throw Error('DSS_SEARCH_FAILED');
    return reply.assigned;
  }
  private async dispatch(job: object, signal: AbortSignal): Promise<SearchReply> {
    if (signal.aborted || this.closed) throw Error('CANCELLED');
    const path = require.resolve('./search-worker');
    const worker = (this.worker ??= new Worker(
      path,
      path.endsWith('.ts') ? { execArgv: ['--require', 'tsx/cjs'] } : {},
    ));
    worker.unref();
    const flag = new Int32Array(new SharedArrayBuffer(4));
    const abort = () => Atomics.store(flag, 0, 1);
    signal.addEventListener('abort', abort, { once: true });
    return new Promise((resolve, reject) => {
      const dispose = () => {
        signal.removeEventListener('abort', abort);
        worker.off('error', failed);
        worker.off('exit', exited);
        worker.off('message', received);
      };
      const failed = (e: Error) => {
        dispose();
        this.worker = undefined;
        reject(e);
      };
      const exited = () => failed(Error('DSS_WORKER_EXIT'));
      const received = (reply: SearchReply | { error: string }) => {
        dispose();
        if ('error' in reply) reject(Error('DSS_SEARCH_FAILED'));
        else resolve(reply);
      };
      worker.once('error', failed);
      worker.once('exit', exited);
      worker.once('message', received);
      worker.postMessage({ ...job, flag: flag.buffer });
    });
  }
  async close() {
    this.closed = true;
    for (const waiter of this.waiting) waiter.cancel();
    await this.worker?.terminate();
  }
}
