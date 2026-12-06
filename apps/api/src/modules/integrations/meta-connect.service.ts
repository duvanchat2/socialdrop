import { Injectable, Logger, HttpException, HttpStatus } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import Redis from 'ioredis';
import { PrismaService, encryptToken, decryptToken } from '@socialdrop/prisma';
import { GRAPH_API_BASE, graphFetch } from '@socialdrop/integrations';
import { Platform } from '@socialdrop/shared';

/** A Facebook Page the user manages, with the Instagram business account linked to it (if any). */
export interface MetaPage {
  id: string;
  name: string;
  access_token: string;
  instagram_business_account?: { id: string; username?: string };
}

/** What the page selector may see — never includes tokens. */
export interface MetaPageOption {
  id: string;
  name: string;
  instagramUsername: string | null;
}

interface PendingSelection {
  workspaceId: string;
  pages: MetaPage[];
}

const PENDING_TTL_SECONDS = 600;
const pendingKey = (id: string) => `meta:pending:${id}`;

/**
 * Facebook Login for Pages + Instagram: exchanges the OAuth code, lists the pages the user
 * granted via /me/accounts, and stores the page they choose (token encrypted at rest) as a
 * FACEBOOK integration plus, when linked, an INSTAGRAM integration that publishes through
 * the same page token.
 */
@Injectable()
export class MetaConnectService {
  private readonly logger = new Logger(MetaConnectService.name);
  private readonly redis: Redis;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {
    this.redis = new Redis({
      host: config.get<string>('redis.host', 'localhost'),
      port: config.get<number>('redis.port', 6379),
      lazyConnect: true,
    });
  }

  /** redirect_uri used both in the dialog and in the code exchange (must match exactly). */
  get redirectUri(): string {
    return this.config.get<string>('FACEBOOK_REDIRECT_URI', '');
  }

  private get appId(): string {
    return this.config.get<string>('FACEBOOK_APP_ID', '');
  }

  private get appSecret(): string {
    return this.config.get<string>('FACEBOOK_APP_SECRET', '');
  }

  /** code → short-lived token → long-lived user token. */
  async exchangeCode(code: string, redirectUri = this.redirectUri): Promise<string> {
    const shortRes = await graphFetch(
      `${GRAPH_API_BASE}/oauth/access_token?${new URLSearchParams({
        client_id: this.appId,
        client_secret: this.appSecret,
        redirect_uri: redirectUri,
        code,
      })}`,
    );
    const short = (await shortRes.json()) as { access_token?: string; error?: { message?: string } };
    if (!short.access_token) {
      throw new HttpException(`Meta rejected the login code: ${short.error?.message ?? 'unknown error'}`, HttpStatus.BAD_GATEWAY);
    }

    const longRes = await graphFetch(
      `${GRAPH_API_BASE}/oauth/access_token?${new URLSearchParams({
        grant_type: 'fb_exchange_token',
        client_id: this.appId,
        client_secret: this.appSecret,
        fb_exchange_token: short.access_token,
      })}`,
    );
    const long = (await longRes.json()) as { access_token?: string };
    return long.access_token ?? short.access_token;
  }

  /** Pages the user granted (id, name, page token, linked Instagram business account). */
  async listPages(userToken: string): Promise<MetaPage[]> {
    const fields = 'id,name,access_token,instagram_business_account{id,username}';
    const res = await graphFetch(
      `${GRAPH_API_BASE}/me/accounts?${new URLSearchParams({ fields, limit: '100', access_token: userToken })}`,
    );
    const body = (await res.json()) as { data?: MetaPage[]; error?: { message?: string } };
    if (!res.ok || !body.data) {
      throw new HttpException(`Could not list Facebook pages: ${body.error?.message ?? res.status}`, HttpStatus.BAD_GATEWAY);
    }
    return body.data.filter((p) => !!p.access_token);
  }

  toOptions(pages: MetaPage[]): MetaPageOption[] {
    return pages.map((p) => ({
      id: p.id,
      name: p.name,
      instagramUsername: p.instagram_business_account?.username ?? null,
    }));
  }

  /** Persist the chosen page (+ its Instagram account). Safe to repeat: upserts on (workspace, platform, profile). */
  async savePage(workspaceId: string, page: MetaPage): Promise<{ facebook: string; instagram: string | null }> {
    const encrypted = encryptToken(page.access_token);

    const upsert = (platform: Platform, profileId: string, accountName: string, metadata: Record<string, unknown>) =>
      this.prisma.integration.upsert({
        where: { workspaceId_platform_profileId: { workspaceId, platform, profileId } },
        update: { accessToken: encrypted, accountName, metadata: metadata as any, needsReauth: false },
        create: { workspaceId, platform, profileId, accessToken: encrypted, accountName, metadata: metadata as any },
      });

    await upsert(Platform.FACEBOOK, page.id, page.name, { source: 'meta-login', pageId: page.id });

    const ig = page.instagram_business_account;
    if (ig?.id) {
      const handle = ig.username ? `@${ig.username}` : ig.id;
      await upsert(Platform.INSTAGRAM, ig.id, handle, {
        source: 'meta-login',
        pageId: page.id,
        pageName: page.name,
        username: ig.username ?? null,
      });
    }
    this.logger.log(`[Meta] Connected page ${page.id} (ig=${ig?.id ?? 'none'}) for workspace ${workspaceId}`);
    return { facebook: page.id, instagram: ig?.id ?? null };
  }

  /** Park the pages (with tokens, encrypted) for up to 10 minutes while the user picks one. */
  async createPending(workspaceId: string, pages: MetaPage[]): Promise<string> {
    const id = randomUUID();
    const payload: PendingSelection = { workspaceId, pages };
    await this.redis.set(pendingKey(id), encryptToken(JSON.stringify(payload)), 'EX', PENDING_TTL_SECONDS);
    return id;
  }

  private async readPending(id: string, workspaceId: string): Promise<PendingSelection> {
    const raw = await this.redis.get(pendingKey(id));
    if (!raw) throw new HttpException('The page selection expired. Connect again.', HttpStatus.GONE);
    const pending = JSON.parse(decryptToken(raw)) as PendingSelection;
    if (pending.workspaceId !== workspaceId) throw new HttpException('Selection belongs to another workspace', HttpStatus.FORBIDDEN);
    return pending;
  }

  async getPendingOptions(id: string, workspaceId: string): Promise<MetaPageOption[]> {
    return this.toOptions((await this.readPending(id, workspaceId)).pages);
  }

  async selectPending(id: string, pageId: string, workspaceId: string) {
    const pending = await this.readPending(id, workspaceId);
    const page = pending.pages.find((p) => p.id === pageId);
    if (!page) throw new HttpException('Page not in the granted list', HttpStatus.BAD_REQUEST);
    const result = await this.savePage(workspaceId, page);
    await this.redis.del(pendingKey(id));
    return result;
  }
}
