import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'reflect-metadata';

vi.mock('@nestjs/common', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@nestjs/common')>();
  return { ...actual, Logger: class { log = vi.fn(); warn = vi.fn(); error = vi.fn(); } };
});

import { PostSchedulerProcessor } from './post-scheduler.processor.js';

const prisma = { postIntegration: { findUnique: vi.fn() } };
const redis = { set: vi.fn(), del: vi.fn() };
const queue = { getRepeatableJobs: vi.fn().mockResolvedValue([]), add: vi.fn(), client: Promise.resolve(redis) };

function make() {
  const p = new PostSchedulerProcessor(prisma as any, {} as any, queue as any, { push: vi.fn() } as any, {} as any, {} as any) as any;
  p.doPublishPost = vi.fn().mockResolvedValue(undefined);
  return p;
}

describe('PostSchedulerProcessor.publishPost — duplicate-publish guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    redis.set.mockResolvedValue('OK');
    redis.del.mockResolvedValue(1);
  });

  it('publishes once when pending and acquires/releases the lock', async () => {
    prisma.postIntegration.findUnique.mockResolvedValue({ status: 'PUBLISHING', platformPostId: null });
    const p = make();
    await p.publishPost('pi-1');
    expect(redis.set).toHaveBeenCalledWith('publish-lock:pi-1', expect.any(String), 'EX', 300, 'NX');
    expect(p.doPublishPost).toHaveBeenCalledTimes(1);
    expect(redis.del).toHaveBeenCalledWith('publish-lock:pi-1');
  });

  it('skips a second delivery of the same job once the first has published (status PUBLISHED)', async () => {
    prisma.postIntegration.findUnique.mockResolvedValue({ status: 'PUBLISHED', platformPostId: '17921687691523637' });
    const p = make();
    await p.publishPost('pi-1');
    expect(p.doPublishPost).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
  });

  it('skips when a platformPostId is already stored even if the status was not updated', async () => {
    prisma.postIntegration.findUnique.mockResolvedValue({ status: 'PUBLISHING', platformPostId: 'abc' });
    const p = make();
    await p.publishPost('pi-1');
    expect(p.doPublishPost).not.toHaveBeenCalled();
  });

  it('skips when another worker holds the lock (concurrent delivery)', async () => {
    prisma.postIntegration.findUnique.mockResolvedValue({ status: 'PUBLISHING', platformPostId: null });
    redis.set.mockResolvedValue(null);
    const p = make();
    await p.publishPost('pi-1');
    expect(p.doPublishPost).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled(); // never release a lock we do not own
  });

  it('releases the lock even if publishing throws, so BullMQ/scanner can retry', async () => {
    prisma.postIntegration.findUnique.mockResolvedValue({ status: 'PENDING', platformPostId: null });
    const p = make();
    p.doPublishPost.mockRejectedValue(new Error('boom'));
    await expect(p.publishPost('pi-1')).rejects.toThrow('boom');
    expect(redis.del).toHaveBeenCalledWith('publish-lock:pi-1');
  });
});
