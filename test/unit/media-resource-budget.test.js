import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough, Readable } from 'node:stream';
import { createMediaResourceBudget } from '../../packages/content/media-resource-budget.js';

afterEach(() => vi.useRealTimers());

function response() {
  const res = new PassThrough();
  res.resume();
  return res;
}

describe('shared media response resource budget', () => {
  it('reserves worst-case bytes and rejects capacity without building a queue', () => {
    const budget = createMediaResourceBudget({ maxRequests: 3, maxBytes: 8, responseMaxBytes: 4 });
    const first = budget.acquire(new EventEmitter());
    const second = budget.acquire(new EventEmitter());
    expect(budget.acquire(new EventEmitter())).toBeNull();
    expect(budget.snapshot()).toEqual({ active: 2, reserved: 8 });
    first.release(); first.release(); second.release();
    expect(budget.snapshot()).toEqual({ active: 0, reserved: 0 });
  });

  it('holds a reservation after upstream work completes until the slow response finishes', () => {
    const budget = createMediaResourceBudget({ maxRequests: 1 });
    const res = response();
    const source = new PassThrough();
    const lease = budget.acquire(res);
    lease.pipe(source, res, vi.fn());
    lease.release();
    expect(budget.acquire(new EventEmitter())).toBeNull();
    res.emit('finish');
    expect(budget.snapshot().active).toBe(0);
    expect(source.destroyed).toBe(true);
  });

  it('does not release capacity when a client disconnects while its fetch is pending', () => {
    const budget = createMediaResourceBudget({ maxRequests: 1 });
    const res = new EventEmitter();
    const lease = budget.acquire(res);
    res.emit('close');
    expect(budget.acquire(new EventEmitter())).toBeNull();
    expect(budget.snapshot().active).toBe(1);
    lease.release();
    expect(budget.snapshot().active).toBe(0);
  });

  it('refuses to start a response stream after the client has disconnected', () => {
    const budget = createMediaResourceBudget();
    const res = response();
    const lease = budget.acquire(res);
    res.emit('close');
    const source = new PassThrough();
    lease.pipe(source, res, vi.fn());
    lease.release();
    expect(source.destroyed).toBe(true);
    expect(budget.snapshot().active).toBe(0);
  });

  it('bounds streamed bytes without buffering the response', async () => {
    const budget = createMediaResourceBudget({ responseMaxBytes: 4 });
    const res = response();
    const lease = budget.acquire(res);
    const error = new Promise(resolve => lease.pipe(Readable.from(Buffer.alloc(5)), res, resolve));
    lease.release();
    expect(await error).toMatchObject({ upstreamStatus: 413 });
    expect(budget.snapshot()).toEqual({ active: 0, reserved: 0 });
  });

  it('closes timed-out responses but keeps pending work reserved until it settles', () => {
    vi.useFakeTimers();
    const budget = createMediaResourceBudget({ maxRequests: 1, deadlineMs: 1000 });
    const res = response();
    const lease = budget.acquire(res);
    vi.advanceTimersByTime(1000);
    expect(res.destroyed).toBe(true);
    expect(budget.snapshot().active).toBe(1);
    lease.release();
    expect(budget.snapshot().active).toBe(0);
  });
});
