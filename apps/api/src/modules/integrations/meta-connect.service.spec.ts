import { describe, it, expect, vi, beforeEach } from 'vitest';
import 'reflect-metadata';

const { redisStore, graphFetchMock } = vi.hoisted(() => ({
  redisStore: new Map<string, string>(),
  graphFetchMock: vi.fn(),
}));

vi.mock('ioredis', () => ({
  default: class {
    async set(k: string, v: string) { redisStore.set(k, v); return 'OK'; }
    async get(k: string) { return redisStore.get(k) ?? null; }
    async del(k: string) { redisStore.delete(k); return 1; }
  },
}));
vi.mock('@socialdrop/integrations', () => ({
  GRAPH_API_BASE: 'https://graph.facebook.com/v25.0',
  graphFetch: graphFetchMock,
}));
vi.mock('@socialdrop/prisma', () => ({
  PrismaService: class {},
  encryptToken: (t: string) => `enc(${t})`,
  decryptToken: (t: string) => t.replace(/^enc\((.*)\)$/s, '$1'),
}));

import { MetaConnectService, type MetaPage } from './meta-connect.service.js';

const prisma = { integration: { upsert: vi.fn() } };
const config = { get: (k: string, d?: unknown) => ({ FACEBOOK_APP_ID: 'app1', FACEBOOK_APP_SECRET: 's', FACEBOOK_REDIRECT_URI: 'https://x/cb' } as Record<string, unknown>)[k] ?? d };

const pageWithIg: MetaPage = { id: 'p1', name: 'My Page', access_token: 'PTOK1', instagram_business_account: { id: 'ig1', username: 'mybrand' } };
const pageNoIg: MetaPage = { id: 'p2', name: 'Other Page', access_token: 'PTOK2' };

function svc() { return new MetaConnectService(prisma as any, config as any); }
const json = (body: unknown, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => body });

describe('MetaConnectService', () => {
  beforeEach(() => { redisStore.clear(); vi.clearAllMocks(); });

  it('lists pages via /me/accounts with the requested fields and drops pages without a token', async () => {
    graphFetchMock.mockResolvedValue(json({ data: [pageWithIg, { id: 'x', name: 'no token' }] }));
    const pages = await svc().listPages('USERTOK');
    const url = graphFetchMock.mock.calls[0][0] as string;
    expect(url).toContain('/me/accounts?');
    expect(decodeURIComponent(url)).toContain('fields=id,name,access_token,instagram_business_account{id,username}');
    expect(pages.map((p) => p.id)).toEqual(['p1']);
  });

  it('saves the page as FACEBOOK and the linked account as INSTAGRAM (@username), token encrypted', async () => {
    await svc().savePage('ws1', pageWithIg);
    expect(prisma.integration.upsert).toHaveBeenCalledTimes(2);
    const [fb, ig] = prisma.integration.upsert.mock.calls.map((c) => c[0]);
    expect(fb.create).toMatchObject({ workspaceId: 'ws1', platform: 'FACEBOOK', profileId: 'p1', accountName: 'My Page', accessToken: 'enc(PTOK1)' });
    expect(ig.create).toMatchObject({ platform: 'INSTAGRAM', profileId: 'ig1', accountName: '@mybrand', accessToken: 'enc(PTOK1)' });
  });

  it('saves only the Facebook page when no Instagram account is linked', async () => {
    const r = await svc().savePage('ws1', pageNoIg);
    expect(prisma.integration.upsert).toHaveBeenCalledTimes(1);
    expect(r.instagram).toBeNull();
  });

  it('pending selection never exposes tokens and is tied to the workspace', async () => {
    const s = svc();
    const id = await s.createPending('ws1', [pageWithIg, pageNoIg]);
    const options = await s.getPendingOptions(id, 'ws1');
    expect(options).toEqual([
      { id: 'p1', name: 'My Page', instagramUsername: 'mybrand' },
      { id: 'p2', name: 'Other Page', instagramUsername: null },
    ]);
    expect(JSON.stringify(options)).not.toContain('PTOK');
    await expect(s.getPendingOptions(id, 'other-ws')).rejects.toThrow(/another workspace/);
  });

  it('selecting a pending page saves it and consumes the selection; unknown page is rejected', async () => {
    const s = svc();
    const id = await s.createPending('ws1', [pageWithIg, pageNoIg]);
    await expect(s.selectPending(id, 'nope', 'ws1')).rejects.toThrow(/not in the granted list/);
    await s.selectPending(id, 'p2', 'ws1');
    expect(prisma.integration.upsert.mock.calls[0][0].create).toMatchObject({ profileId: 'p2' });
    await expect(s.getPendingOptions(id, 'ws1')).rejects.toThrow(/expired/);
  });
});
