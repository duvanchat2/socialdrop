import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'reflect-metadata';

const { graphFetchMock } = vi.hoisted(() => ({ graphFetchMock: vi.fn() }));

vi.mock('@socialdrop/integrations', () => ({ GRAPH_API_BASE: 'https://graph.facebook.com/v25.0', graphFetch: graphFetchMock }));
vi.mock('@socialdrop/prisma', () => ({ PrismaService: class {}, encryptToken: (t: string) => t, decryptToken: (t: string) => t }));
vi.mock('googleapis', () => ({ google: {} }));

import { MetricsService } from './metrics.service.js';

const ok = (data: unknown) => ({ ok: true, status: 200, json: async () => data });
const bad = () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'invalid metric' } }) });
const svc = () => new MetricsService({} as any, { get: () => undefined } as any) as any;

describe('MetricsService insights (Graph v25 metrics)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('requests reach, saved, shares and views for an Instagram media (not impressions)', async () => {
    graphFetchMock.mockResolvedValue(ok({ data: [
      { name: 'reach', values: [{ value: 120 }] }, { name: 'saved', values: [{ value: 7 }] },
      { name: 'shares', values: [{ value: 3 }] }, { name: 'views', values: [{ value: 450 }] },
    ] }));
    const r = await svc().fetchIgInsights('m1', 'tok');
    expect(graphFetchMock.mock.calls[0][0]).toContain('metric=reach,saved,shares,views');
    expect(graphFetchMock.mock.calls[0][0]).not.toContain('impressions');
    expect(r).toEqual({ reach: 120, saved: 7, shares: 3, views: 450 });
  });

  it('falls back to a smaller metric set when Meta rejects one, instead of returning zeros', async () => {
    graphFetchMock
      .mockResolvedValueOnce(bad())
      .mockResolvedValueOnce(ok({ data: [{ name: 'reach', values: [{ value: 50 }] }, { name: 'views', values: [{ value: 80 }] }] }));
    const r = await svc().fetchIgInsights('m1', 'tok');
    expect(graphFetchMock.mock.calls[1][0]).toContain('metric=reach,views');
    expect(r).toEqual({ reach: 50, saved: 0, shares: 0, views: 80 });
  });

  it('reads total_value rows (account-level) and returns null on API error', async () => {
    graphFetchMock.mockResolvedValueOnce(ok({ data: [{ name: 'reach', total_value: { value: 999 } }] }));
    const rows = await svc().fetchInsightRows('u');
    expect(rows.get('reach')).toBe(999);
    graphFetchMock.mockResolvedValueOnce(bad());
    expect(await svc().fetchInsightRows('u')).toBeNull();
  });
});

describe('MetricsService.getHistory (real series for Analytics)', () => {
  const day = (iso: string) => new Date(`${iso}T12:00:00Z`);

  it('builds one point per day (last sync wins), sums platforms, and leaves gaps instead of inventing data', async () => {
    const prisma = {
      platformMetrics: { findMany: vi.fn().mockResolvedValue([
        { platform: 'INSTAGRAM', followersCount: 1000, reachTotal: 50, impressionsTotal: 100, recordedAt: day('2026-12-01') },
        { platform: 'INSTAGRAM', followersCount: 1010, reachTotal: 60, impressionsTotal: 120, recordedAt: new Date('2026-12-01T18:00:00Z') },
        { platform: 'FACEBOOK',  followersCount: 170,  reachTotal: null, impressionsTotal: null, recordedAt: day('2026-12-01') },
        { platform: 'INSTAGRAM', followersCount: 1020, reachTotal: 70, impressionsTotal: 130, recordedAt: day('2026-12-03') },
      ]) },
      postAnalytics: { findMany: vi.fn().mockResolvedValue([
        { publishedAt: day('2026-12-02'), recordedAt: day('2026-12-05'), likes: 4, comments: 1, saves: 2, shares: 3, reach: 100 },
        { publishedAt: null, recordedAt: day('2026-12-02'), likes: 6, comments: 0, saves: 0, shares: 0, reach: 100 },
      ]) },
      post: { findMany: vi.fn().mockResolvedValue([
        { metadata: null, media: [{ mediaType: 'IMAGE' }] },
        { metadata: null, media: [{ mediaType: 'IMAGE' }, { mediaType: 'IMAGE' }] },
        { metadata: { instagramType: 'REEL' }, media: [{ mediaType: 'VIDEO' }] },
      ]) },
    };
    const svc = new MetricsService(prisma as any, { get: () => undefined } as any);
    const h = await svc.getHistory('ws1', undefined, '30d');

    expect(h.followers).toEqual([{ date: '2026-12-01', value: 1010 + 170 }, { date: '2026-12-03', value: 1020 }]);
    expect(h.reach).toEqual([{ date: '2026-12-01', value: 60 }, { date: '2026-12-03', value: 70 }]); // FB null reach is not counted as 0 data
    expect(h.views).toEqual([{ date: '2026-12-01', value: 120 }, { date: '2026-12-03', value: 130 }]);
    expect(h.likes).toEqual([{ date: '2026-12-02', value: 10 }]);
    expect(h.engagement).toEqual([{ date: '2026-12-02', value: 8 }]); // (likes 10 + comments 1 + saves 2 + shares 3) / reach 200
    expect(h.contentMix).toEqual({ photos: 1, carousels: 1, reels: 1 });
    expect(h.postsByWeekday.reduce((a, b) => a + b, 0)).toBe(2);
  });

  it('returns empty series (no invented points) when there is no data', async () => {
    const prisma = { platformMetrics: { findMany: vi.fn().mockResolvedValue([]) }, postAnalytics: { findMany: vi.fn().mockResolvedValue([]) }, post: { findMany: vi.fn().mockResolvedValue([]) } };
    const h = await new MetricsService(prisma as any, { get: () => undefined } as any).getHistory('ws1', 'INSTAGRAM', '7d');
    expect(h.followers).toEqual([]);
    expect(h.contentMix).toEqual({ photos: 0, carousels: 0, reels: 0 });
    expect(h.postsByWeekday).toEqual([0, 0, 0, 0, 0, 0, 0]);
  });
});
