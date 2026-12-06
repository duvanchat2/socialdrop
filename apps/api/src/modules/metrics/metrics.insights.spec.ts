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
