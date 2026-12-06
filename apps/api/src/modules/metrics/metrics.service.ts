import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { ConfigService } from '@nestjs/config';
import { PrismaService, encryptToken, decryptToken } from '@socialdrop/prisma';
import { Platform } from '@socialdrop/shared';
import { GRAPH_API_BASE, graphFetch } from '@socialdrop/integrations';
import { google } from 'googleapis';

interface IgAccountFields {
  followers_count?: number;
  follows_count?: number;
  media_count?: number;
  id: string;
}

interface IgMedia {
  id: string;
  caption?: string;
  media_url?: string;
  timestamp?: string;
  like_count?: number;
  comments_count?: number;
  media_type?: string;
  error?: { message: string };
}

interface IgInsights {
  reach: number;
  saved: number;
  shares: number;
  /** `views` replaced the deprecated `impressions` media metric (Graph v22+). */
  views: number;
}

interface InsightRow { name: string; values?: { value?: number | Record<string, number> }[]; total_value?: { value?: number } }

interface FbPage {
  id: string;
  fan_count?: number;
  followers_count?: number;
}

interface FbPost {
  id: string;
  message?: string;
  full_picture?: string;
  created_time?: string;
  likes?: { summary?: { total_count?: number } };
  comments?: { summary?: { total_count?: number } };
  shares?: { count?: number };
}

interface YtChannelStats {
  subscriberCount?: string;
  viewCount?: string;
  videoCount?: string;
  hiddenSubscriberCount?: boolean;
}

interface YtVideo {
  id: string;
  snippet?: { title?: string; publishedAt?: string; thumbnails?: { default?: { url?: string } } };
  statistics?: { viewCount?: string; likeCount?: string; commentCount?: string };
}

@Injectable()
export class MetricsService {
  private readonly logger = new Logger(MetricsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
  ) {}

  // ── Instagram ─────────────────────────────────────────────────────────────
  async syncInstagram(workspaceId: string): Promise<void> {
    const integration = await this.prisma.integration.findFirst({
      where: { workspaceId, platform: 'INSTAGRAM' },
    });
    if (!integration) {
      this.logger.log(`[Metrics] No INSTAGRAM integration for user ${workspaceId}`);
      return;
    }

    const token = decryptToken(integration.accessToken);
    const igId = integration.profileId;
    if (!igId) {
      this.logger.warn(`[Metrics] INSTAGRAM integration ${integration.id} has no profileId`);
      return;
    }

    try {
      // Account-level stats
      const accountRes = await graphFetch(
        `${GRAPH_API_BASE}/${igId}?fields=followers_count,follows_count,media_count&access_token=${token}`,
      );
      if (accountRes.ok) {
        const account = (await accountRes.json()) as IgAccountFields;
        // Account-level reach/views for the last 28 days (instagram_manage_insights).
        const since = Math.floor(Date.now() / 1000) - 28 * 86400;
        const until = Math.floor(Date.now() / 1000);
        const acct = await this.fetchInsightRows(
          `${GRAPH_API_BASE}/${igId}/insights?metric=reach,views&metric_type=total_value&period=day&since=${since}&until=${until}&access_token=${token}`,
        );
        await this.prisma.platformMetrics.create({
          data: {
            workspaceId,
            platform: 'INSTAGRAM',
            followersCount: account.followers_count ?? 0,
            followingCount: account.follows_count ?? null,
            postsCount: account.media_count ?? null,
            reachTotal: acct?.get('reach') ?? null,
            impressionsTotal: acct?.get('views') ?? null,
          },
        });
      }

      // Media posts — only use fields valid for /{ig-user-id}/media
      // reach/impressions/saved/shares are NOT valid media fields; they require separate /insights calls
      const mediaRes = await graphFetch(
        `${GRAPH_API_BASE}/${igId}/media?fields=id,caption,media_url,timestamp,like_count,comments_count,media_type&limit=25&access_token=${token}`,
      );
      if (!mediaRes.ok) {
        const errBody = await mediaRes.text();
        this.logger.warn(`[Metrics] Instagram media fetch failed (${mediaRes.status}): ${errBody}`);
      } else {
        const mediaData = (await mediaRes.json()) as { data?: IgMedia[]; error?: { message: string } };
        if (mediaData.error) {
          this.logger.warn(`[Metrics] Instagram media API error: ${mediaData.error.message}`);
        } else {
          const posts = mediaData.data ?? [];
          for (const p of posts) {
            const insights = await this.fetchIgInsights(p.id, token);
            const likes = p.like_count ?? 0;
            const comments = p.comments_count ?? 0;

            // PostAnalytics stays the "latest snapshot" view (upsert, overwrites).
            await this.prisma.postAnalytics.upsert({
              where: { workspaceId_platform_platformPostId: { workspaceId, platform: 'INSTAGRAM', platformPostId: p.id } },
              update: {
                likes,
                comments,
                reach: insights.reach,
                // `impressions` is deprecated by Meta; keep the legacy column filled with `views`.
                impressions: insights.views,
                views: insights.views,
                shares: insights.shares,
                saves: insights.saved,
                recordedAt: new Date(),
              },
              create: {
                workspaceId,
                platform: 'INSTAGRAM',
                platformPostId: p.id,
                caption: p.caption ?? null,
                mediaUrl: p.media_url ?? null,
                likes,
                comments,
                reach: insights.reach,
                impressions: insights.views,
                views: insights.views,
                shares: insights.shares,
                saves: insights.saved,
                publishedAt: p.timestamp ? new Date(p.timestamp) : null,
              },
            });

            // PostMetricSnapshot is append-only — every sync run adds a new row,
            // which is what powers the per-post history endpoint/chart.
            await this.prisma.postMetricSnapshot.create({
              data: {
                workspaceId,
                platform: 'INSTAGRAM',
                platformPostId: p.id,
                likes,
                comments,
                reach: insights.reach,
                impressions: insights.views,
                views: insights.views,
                shares: insights.shares,
                saves: insights.saved,
              },
            });

            // Basic spacing between insights calls, on top of graphFetch's own
            // per-request backoff, to stay further under Graph API rate limits.
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
          this.logger.log(`[Metrics] Instagram: synced ${posts.length} posts for user ${workspaceId}`);
        }
      }
    } catch (err) {
      this.logger.error(`[Metrics] Instagram sync failed for ${workspaceId}: ${(err as Error).message}`);
    }
  }

  /**
   * Per-post insights from `/{ig-media-id}/insights` (instagram_manage_insights).
   * Current Graph metrics: reach, saved, shares, views (`impressions` is deprecated for media
   * created after 2024-07-02 and `views` is its replacement). One invalid metric fails the whole
   * request, so we fall back to smaller sets; anything unavailable degrades to 0.
   */
  private async fetchIgInsights(mediaId: string, token: string): Promise<IgInsights> {
    const empty: IgInsights = { reach: 0, saved: 0, shares: 0, views: 0 };
    for (const metrics of ['reach,saved,shares,views', 'reach,views', 'reach']) {
      const byName = await this.fetchInsightRows(`${GRAPH_API_BASE}/${mediaId}/insights?metric=${metrics}&access_token=${token}`);
      if (byName) {
        return {
          reach: byName.get('reach') ?? 0,
          saved: byName.get('saved') ?? 0,
          shares: byName.get('shares') ?? 0,
          views: byName.get('views') ?? 0,
        };
      }
    }
    return empty;
  }

  /** GET an insights URL → metric name → numeric value (first value / total_value). null on API error. */
  private async fetchInsightRows(url: string): Promise<Map<string, number> | null> {
    try {
      const res = await graphFetch(url);
      if (!res.ok) return null;
      const data = (await res.json()) as { data?: InsightRow[]; error?: { message: string } };
      if (data.error) return null;
      const out = new Map<string, number>();
      for (const row of data.data ?? []) {
        const last = row.values?.[row.values.length - 1]?.value;
        const v = row.total_value?.value ?? (typeof last === 'number' ? last : undefined);
        if (typeof v === 'number') out.set(row.name, v);
      }
      return out;
    } catch {
      return null;
    }
  }

  // ── Facebook ──────────────────────────────────────────────────────────────
  async syncFacebook(workspaceId: string): Promise<void> {
    const integration = await this.prisma.integration.findFirst({
      where: { workspaceId, platform: 'FACEBOOK' },
    });
    if (!integration) {
      this.logger.log(`[Metrics] No FACEBOOK integration for user ${workspaceId}`);
      return;
    }

    const token = decryptToken(integration.accessToken);
    const pageId = integration.profileId;
    if (!pageId) {
      this.logger.warn(`[Metrics] FACEBOOK integration ${integration.id} has no profileId`);
      return;
    }

    try {
      // Page-level stats
      const pageRes = await graphFetch(
        `${GRAPH_API_BASE}/${pageId}?fields=fan_count,followers_count&access_token=${token}`,
      );
      if (pageRes.ok) {
        const page = (await pageRes.json()) as FbPage;
        // Page insights (pages_read_engagement): `page_impressions*`/`page_fans` were deprecated;
        // current equivalents are page_media_view (views), page_total_media_view_unique (reach)
        // and page_post_engagements. Missing permission/metric → null, never a failed sync.
        const pi = await this.fetchInsightRows(
          `${GRAPH_API_BASE}/${pageId}/insights?metric=page_total_media_view_unique,page_media_view,page_post_engagements&period=days_28&access_token=${token}`,
        );
        const pageReach = pi?.get('page_total_media_view_unique') ?? null;
        const pageEngagements = pi?.get('page_post_engagements') ?? null;
        await this.prisma.platformMetrics.create({
          data: {
            workspaceId,
            platform: 'FACEBOOK',
            followersCount: page.followers_count ?? page.fan_count ?? 0,
            reachTotal: pageReach,
            impressionsTotal: pi?.get('page_media_view') ?? null,
            engagementRate: pageReach && pageEngagements != null ? Math.round((pageEngagements / pageReach) * 10000) / 100 : null,
          },
        });
      }

      // Posts
      const postsRes = await graphFetch(
        `${GRAPH_API_BASE}/${pageId}/posts?fields=id,message,full_picture,created_time,likes.summary(true),comments.summary(true),shares&limit=25&access_token=${token}`,
      );
      if (postsRes.ok) {
        const postsData = (await postsRes.json()) as { data?: FbPost[] };
        const posts = postsData.data ?? [];
        for (const p of posts) {
          // post_impressions* are deprecated → post_media_view (views) / post_total_media_view_unique (reach)
          const pins = await this.fetchInsightRows(
            `${GRAPH_API_BASE}/${p.id}/insights?metric=post_media_view,post_total_media_view_unique&access_token=${token}`,
          );
          const reach = pins?.get('post_total_media_view_unique') ?? 0;
          const views = pins?.get('post_media_view') ?? 0;
          await this.prisma.postAnalytics.upsert({
            where: { workspaceId_platform_platformPostId: { workspaceId, platform: 'FACEBOOK', platformPostId: p.id } },
            update: {
              likes: p.likes?.summary?.total_count ?? 0,
              comments: p.comments?.summary?.total_count ?? 0,
              shares: p.shares?.count ?? 0,
              reach,
              views,
              impressions: views,
              recordedAt: new Date(),
            },
            create: {
              workspaceId,
              platform: 'FACEBOOK',
              platformPostId: p.id,
              caption: p.message ?? null,
              mediaUrl: p.full_picture ?? null,
              likes: p.likes?.summary?.total_count ?? 0,
              comments: p.comments?.summary?.total_count ?? 0,
              shares: p.shares?.count ?? 0,
              reach,
              views,
              impressions: views,
              publishedAt: p.created_time ? new Date(p.created_time) : null,
            },
          });
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        this.logger.log(`[Metrics] Facebook: synced ${posts.length} posts for user ${workspaceId}`);
      }
    } catch (err) {
      this.logger.error(`[Metrics] Facebook sync failed for ${workspaceId}: ${(err as Error).message}`);
    }
  }

  /** Fetch likes/comments/shares for a single Facebook post by ID (for per-script feedback loops). */
  async getFacebookPostMetrics(
    workspaceId: string,
    postId: string,
  ): Promise<{ likes: number; comments: number; shares: number } | null> {
    const integration = await this.prisma.integration.findFirst({
      where: { workspaceId, platform: 'FACEBOOK' },
    });
    if (!integration?.accessToken) return null;
    const token = decryptToken(integration.accessToken);

    try {
      const res = await graphFetch(
        `${GRAPH_API_BASE}/${postId}?fields=likes.summary(true),comments.summary(true),shares&access_token=${token}`,
      );
      if (!res.ok) return null;
      const data = (await res.json()) as FbPost;
      return {
        likes: data.likes?.summary?.total_count ?? 0,
        comments: data.comments?.summary?.total_count ?? 0,
        shares: data.shares?.count ?? 0,
      };
    } catch (err) {
      this.logger.error(`[Metrics] Facebook post metrics failed for ${postId}: ${(err as Error).message}`);
      return null;
    }
  }

  /** Fetch views/likes for a single YouTube video by ID (for per-script feedback loops). */
  async getYouTubeVideoMetrics(
    workspaceId: string,
    videoId: string,
  ): Promise<{ views: number; likes: number } | null> {
    const ctx = await this.getYoutubeClient(workspaceId);
    if (!ctx) return null;

    try {
      const youtube = google.youtube({ version: 'v3', auth: ctx.oauth2Client });
      const res = await youtube.videos.list({ part: ['statistics'], id: [videoId] });
      const stats = res.data.items?.[0]?.statistics;
      if (!stats) return null;
      return {
        views: parseInt(stats.viewCount ?? '0', 10),
        likes: parseInt(stats.likeCount ?? '0', 10),
      };
    } catch (err) {
      this.logger.error(`[Metrics] YouTube video metrics failed for ${videoId}: ${(err as Error).message}`);
      return null;
    }
  }

  // ── YouTube helpers ───────────────────────────────────────────────────────

  /** Build an OAuth2Client from stored integration credentials and auto-persist refreshed tokens. */
  private async getYoutubeClient(workspaceId: string) {
    const integration = await this.prisma.integration.findFirst({
      where: { workspaceId, platform: 'YOUTUBE' },
    });
    if (!integration) return null;

    const oauth2Client = new google.auth.OAuth2(
      this.config.get<string>('YOUTUBE_CLIENT_ID', ''),
      this.config.get<string>('YOUTUBE_CLIENT_SECRET', ''),
      this.config.get<string>('YOUTUBE_REDIRECT_URI', ''),
    );

    oauth2Client.setCredentials({
      access_token: decryptToken(integration.accessToken),
      refresh_token: integration.refreshToken ? decryptToken(integration.refreshToken) : undefined,
      expiry_date: integration.tokenExpiry?.getTime(),
    });

    // Save refreshed tokens back to DB automatically
    oauth2Client.on('tokens', async (tokens) => {
      this.logger.log(`[Metrics] YouTube token refreshed for integration=${integration.id}`);
      await this.prisma.integration.update({
        where: { id: integration.id },
        data: {
          accessToken: tokens.access_token ? encryptToken(tokens.access_token) : integration.accessToken,
          ...(tokens.refresh_token ? { refreshToken: encryptToken(tokens.refresh_token) } : {}),
          ...(tokens.expiry_date ? { tokenExpiry: new Date(tokens.expiry_date) } : {}),
        },
      });
    });

    return { oauth2Client, integration };
  }

  // ── YouTube ───────────────────────────────────────────────────────────────
  async syncYouTube(workspaceId: string): Promise<void> {
    const ctx = await this.getYoutubeClient(workspaceId);
    if (!ctx) {
      this.logger.log(`[Metrics] No YOUTUBE integration for user ${workspaceId}`);
      return;
    }
    const { oauth2Client, integration } = ctx;

    try {
      const youtube = google.youtube({ version: 'v3', auth: oauth2Client });

      // ── Channel stats ──────────────────────────────────────────────────
      const channelRes = await youtube.channels.list({
        part: ['statistics'],
        mine: true,
      });

      const stats = channelRes.data.items?.[0]?.statistics as YtChannelStats | undefined;
      if (stats) {
        if (stats.hiddenSubscriberCount) {
          this.logger.warn(`[Metrics] YouTube subscriberCount is hidden for integration=${integration.id} — storing 0`);
        }
        await this.prisma.platformMetrics.create({
          data: {
            workspaceId,
            platform: 'YOUTUBE',
            // When subscribers are hidden the API returns hiddenSubscriberCount=true and no subscriberCount
            followersCount: stats.hiddenSubscriberCount ? 0 : parseInt(stats.subscriberCount ?? '0', 10),
            postsCount: parseInt(stats.videoCount ?? '0', 10),
            reachTotal: parseInt(stats.viewCount ?? '0', 10),
          },
        });
        this.logger.log(
          `[Metrics] YouTube channel: subscribers=${stats.hiddenSubscriberCount ? 'hidden' : stats.subscriberCount} ` +
          `videos=${stats.videoCount} views=${stats.viewCount}`,
        );
      } else {
        this.logger.warn(`[Metrics] YouTube channels.list returned no items for user ${workspaceId}`);
      }

      // ── Uploads playlist → recent videos ──────────────────────────────
      // Use uploads playlist (cheaper than search.list — costs 1 quota unit vs 100)
      const channelDetailRes = await youtube.channels.list({
        part: ['contentDetails'],
        mine: true,
      });
      const uploadsPlaylistId =
        channelDetailRes.data.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;

      if (!uploadsPlaylistId) {
        this.logger.warn(`[Metrics] YouTube: no uploads playlist found for user ${workspaceId}`);
        return;
      }

      const playlistRes = await youtube.playlistItems.list({
        part: ['contentDetails'],
        playlistId: uploadsPlaylistId,
        maxResults: 25,
      });

      const videoIds = (playlistRes.data.items ?? [])
        .map((i) => i.contentDetails?.videoId)
        .filter((id): id is string => !!id);

      if (videoIds.length === 0) {
        this.logger.log(`[Metrics] YouTube: no videos found for user ${workspaceId}`);
        return;
      }

      // ── Video stats ────────────────────────────────────────────────────
      const videosRes = await youtube.videos.list({
        part: ['statistics', 'snippet', 'contentDetails'],
        id: videoIds,
        maxResults: 25,
      });

      const videos = videosRes.data.items ?? [];
      for (const v of videos) {
        const vStats = v.statistics as YtVideo['statistics'];
        const videoId = v.id ?? '';
        await this.prisma.postAnalytics.upsert({
          where: { workspaceId_platform_platformPostId: { workspaceId, platform: 'YOUTUBE', platformPostId: videoId } },
          update: {
            views: parseInt(vStats?.viewCount ?? '0', 10),
            likes: parseInt(vStats?.likeCount ?? '0', 10),
            comments: parseInt(vStats?.commentCount ?? '0', 10),
            recordedAt: new Date(),
          },
          create: {
            workspaceId,
            platform: 'YOUTUBE',
            platformPostId: videoId,
            caption: v.snippet?.title ?? null,
            mediaUrl: v.snippet?.thumbnails?.default?.url ?? null,
            views: parseInt(vStats?.viewCount ?? '0', 10),
            likes: parseInt(vStats?.likeCount ?? '0', 10),
            comments: parseInt(vStats?.commentCount ?? '0', 10),
            publishedAt: v.snippet?.publishedAt ? new Date(v.snippet.publishedAt) : null,
          },
        });
      }
      this.logger.log(`[Metrics] YouTube: synced ${videos.length} videos for user ${workspaceId}`);
    } catch (err) {
      this.logger.error(`[Metrics] YouTube sync failed for ${workspaceId}: ${(err as Error).message}`, (err as Error).stack);
    }
  }

  // ── Sync all platforms ────────────────────────────────────────────────────
  async syncAll(workspaceId: string): Promise<{ instagram: string; facebook: string; youtube: string }> {
    const results = { instagram: 'skipped', facebook: 'skipped', youtube: 'skipped' };

    await Promise.allSettled([
      this.syncInstagram(workspaceId).then(() => { results.instagram = 'ok'; }).catch((e) => { results.instagram = `error: ${(e as Error).message}`; }),
      this.syncFacebook(workspaceId).then(() => { results.facebook = 'ok'; }).catch((e) => { results.facebook = `error: ${(e as Error).message}`; }),
      this.syncYouTube(workspaceId).then(() => { results.youtube = 'ok'; }).catch((e) => { results.youtube = `error: ${(e as Error).message}`; }),
    ]);

    this.logger.log(`[Metrics] syncAll for ${workspaceId}: ${JSON.stringify(results)}`);
    return results;
  }

  // ── Scheduled sync every 6 hours ─────────────────────────────────────────
  @Cron('0 */6 * * *')
  async scheduledSync(): Promise<void> {
    this.logger.log('[Metrics] Scheduled sync triggered');
    const workspaces = await this.prisma.workspace.findMany({ select: { id: true } });
    for (const { id } of workspaces) {
      await this.syncAll(id);
    }
  }

  // ── Snapshot retention (180 days) ─────────────────────────────────────────
  @Cron('0 4 * * *')
  async cleanupOldSnapshots(): Promise<void> {
    const cutoff = new Date();
    cutoff.setDate(cutoff.getDate() - 180);
    const { count } = await this.prisma.postMetricSnapshot.deleteMany({
      where: { recordedAt: { lt: cutoff } },
    });
    if (count > 0) {
      this.logger.log(`[Metrics] cleanupOldSnapshots: removed ${count} snapshots older than ${cutoff.toISOString()}`);
    }
  }

  /** Ordered history for a single post — powers the per-post metrics chart. Scoped to the workspace to avoid leaking another tenant's history by guessing a platformPostId. */
  async getPostMetricHistory(workspaceId: string, platformPostId: string) {
    return this.prisma.postMetricSnapshot.findMany({
      where: { workspaceId, platformPostId },
      orderBy: { recordedAt: 'asc' },
    });
  }

  // ── Queries ───────────────────────────────────────────────────────────────
  private periodToSince(period?: string): Date | undefined {
    if (!period) return undefined;
    const days = period === '7d' ? 7 : period === '14d' ? 14 : period === '90d' ? 90 : 30;
    const since = new Date();
    since.setDate(since.getDate() - days);
    return since;
  }

  async getLatestFollowers(workspaceId: string, platform?: string, period?: string) {
    const platforms = platform ? [platform] : ['INSTAGRAM', 'FACEBOOK', 'YOUTUBE', 'TIKTOK', 'TWITTER'];
    const since = this.periodToSince(period);
    const results = await Promise.all(
      platforms.map((p) =>
        this.prisma.platformMetrics.findFirst({
          where: {
            workspaceId,
            platform: p,
            ...(since ? { recordedAt: { gte: since } } : {}),
          },
          orderBy: { recordedAt: 'desc' },
        }),
      ),
    );
    return results.filter(Boolean);
  }

  /**
   * Real time series for the Analytics charts (replaces the sample curves the web used to generate).
   * - Account series come from PlatformMetrics: one point per day (the last sync of that day, summed
   *   across platforms). reach/views are the 28-day windows Meta reports at each sync.
   * - Post series come from PostAnalytics grouped by the day the post was published.
   * Days with no sync/post simply have no point: the web shows "no data yet" for < 2 points.
   */
  async getHistory(workspaceId: string, platform?: string, period?: string) {
    const since = this.periodToSince(period ?? '30d') as Date;
    const platformWhere = platform && platform !== 'ALL' ? { platform } : {};
    const dayKey = (d: Date) => d.toISOString().slice(0, 10);

    const [snaps, posts, published] = await Promise.all([
      this.prisma.platformMetrics.findMany({
        where: { workspaceId, ...platformWhere, recordedAt: { gte: since } },
        orderBy: { recordedAt: 'asc' },
      }),
      this.prisma.postAnalytics.findMany({
        where: { workspaceId, ...platformWhere, ...this.postDateFilter(since) },
      }),
      this.prisma.post.findMany({
        where: { workspaceId, status: 'PUBLISHED', scheduledAt: { gte: since } },
        select: { metadata: true, media: { select: { mediaType: true } } },
      }),
    ]);

    // Last snapshot per (day, platform), then sum the platforms of each day.
    const lastPerDayPlatform = new Map<string, (typeof snaps)[number]>();
    for (const r of snaps) lastPerDayPlatform.set(`${dayKey(r.recordedAt)}|${r.platform}`, r);
    const byDay = new Map<string, { followers: number; reach: number; views: number; hasReach: boolean; hasViews: boolean }>();
    for (const [key, r] of lastPerDayPlatform) {
      const day = key.slice(0, 10);
      const acc = byDay.get(day) ?? { followers: 0, reach: 0, views: 0, hasReach: false, hasViews: false };
      acc.followers += r.followersCount ?? 0;
      if (r.reachTotal != null) { acc.reach += r.reachTotal; acc.hasReach = true; }
      if (r.impressionsTotal != null) { acc.views += r.impressionsTotal; acc.hasViews = true; }
      byDay.set(day, acc);
    }
    const days = [...byDay.keys()].sort();
    const followers = days.map((date) => ({ date, value: byDay.get(date)!.followers }));
    const reach = days.filter((d) => byDay.get(d)!.hasReach).map((date) => ({ date, value: byDay.get(date)!.reach }));
    const views = days.filter((d) => byDay.get(d)!.hasViews).map((date) => ({ date, value: byDay.get(date)!.views }));

    // Per-post sums by publication day.
    const postDay = new Map<string, { likes: number; comments: number; saves: number; shares: number; reach: number; posts: number }>();
    const postsByWeekday = [0, 0, 0, 0, 0, 0, 0]; // Sunday = 0
    const postsByMonth = new Map<string, number>();
    for (const p of posts) {
      const when = p.publishedAt ?? p.recordedAt;
      const key = dayKey(when);
      const acc = postDay.get(key) ?? { likes: 0, comments: 0, saves: 0, shares: 0, reach: 0, posts: 0 };
      acc.likes += p.likes; acc.comments += p.comments; acc.saves += p.saves; acc.shares += p.shares;
      acc.reach += p.reach; acc.posts += 1;
      postDay.set(key, acc);
      postsByWeekday[when.getUTCDay()] += 1;
      const month = key.slice(0, 7);
      postsByMonth.set(month, (postsByMonth.get(month) ?? 0) + 1);
    }
    const postDays = [...postDay.keys()].sort();
    const series = (pick: (a: { likes: number; comments: number; saves: number; shares: number; reach: number }) => number) =>
      postDays.map((date) => ({ date, value: pick(postDay.get(date)!) }));
    const engagement = postDays
      .filter((d) => postDay.get(d)!.reach > 0)
      .map((date) => {
        const a = postDay.get(date)!;
        return { date, value: Math.round(((a.likes + a.comments + a.saves + a.shares) / a.reach) * 10000) / 100 };
      });

    // Content mix from our own posts: single image, carousel (>1 media) or reel/video.
    const contentMix = { photos: 0, carousels: 0, reels: 0 };
    for (const p of published) {
      const meta = (p.metadata ?? {}) as { instagramType?: string };
      if (meta.instagramType === 'REEL' || p.media.some((m) => m.mediaType === 'VIDEO')) contentMix.reels += 1;
      else if (p.media.length > 1) contentMix.carousels += 1;
      else contentMix.photos += 1;
    }

    return {
      followers, reach, views, engagement,
      likes: series((a) => a.likes), comments: series((a) => a.comments),
      saves: series((a) => a.saves), shares: series((a) => a.shares),
      postsByWeekday,
      postsByMonth: [...postsByMonth.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([month, count]) => ({ month, posts: count })),
      contentMix,
    };
  }

  private postDateFilter(since: Date | undefined) {
    if (!since) return {};
    // Some posts have null publishedAt (API didn't return timestamp).
    // Fall back to recordedAt for those so they still appear in period filters.
    return {
      OR: [
        { publishedAt: { gte: since } },
        { publishedAt: null, recordedAt: { gte: since } },
      ],
    };
  }

  async getPostAnalytics(workspaceId: string, platform?: string, limit = 25, period?: string, sortBy?: string) {
    const since = this.periodToSince(period);
    const orderByField = sortBy === 'views' ? 'views'
      : sortBy === 'likes' ? 'likes'
      : sortBy === 'comments' ? 'comments'
      : sortBy === 'shares' ? 'shares'
      : sortBy === 'engagement' ? 'engagementRate'
      : 'recordedAt';
    return this.prisma.postAnalytics.findMany({
      where: {
        workspaceId,
        ...(platform ? { platform } : {}),
        ...this.postDateFilter(since),
      },
      orderBy: { [orderByField]: 'desc' },
      take: limit,
    });
  }

  // ── Sync status diagnostic ────────────────────────────────────────────────
  async getSyncStatus(workspaceId: string) {
    const platforms = ['INSTAGRAM', 'FACEBOOK', 'YOUTUBE', 'TIKTOK', 'TWITTER'];
    const results = await Promise.all(
      platforms.map(async (platform) => {
        const integration = await this.prisma.integration.findFirst({
          where: { workspaceId, platform: platform as Platform },
          select: { id: true, accountName: true, profileId: true, tokenExpiry: true, createdAt: true },
        });
        const lastMetric = await this.prisma.platformMetrics.findFirst({
          where: { workspaceId, platform: platform as Platform },
          orderBy: { recordedAt: 'desc' },
          select: { recordedAt: true, followersCount: true },
        });
        const postCount = await this.prisma.postAnalytics.count({
          where: { workspaceId, platform: platform as Platform },
        });
        return {
          platform,
          connected: !!integration,
          hasProfileId: !!integration?.profileId,
          accountName: integration?.accountName ?? null,
          tokenExpiry: integration?.tokenExpiry ?? null,
          tokenExpired: integration?.tokenExpiry
            ? integration.tokenExpiry.getTime() < Date.now()
            : false,
          lastSync: lastMetric?.recordedAt ?? null,
          followers: lastMetric?.followersCount ?? 0,
          postCount,
        };
      }),
    );
    return results;
  }

  // ── Goals ─────────────────────────────────────────────────────────────────
  async getGoals(workspaceId: string) {
    return this.prisma.growthGoal.findMany({ where: { workspaceId }, orderBy: { deadline: 'asc' } });
  }

  async createGoal(workspaceId: string, platform: string, metric: string, target: number, deadline: Date) {
    return this.prisma.growthGoal.create({ data: { workspaceId, platform, metric, target, deadline } });
  }

  async deleteGoal(id: string, workspaceId: string) {
    const goal = await this.prisma.growthGoal.findFirst({ where: { id, workspaceId } });
    if (!goal) throw new NotFoundException(`GrowthGoal ${id} not found`);
    return this.prisma.growthGoal.delete({ where: { id } });
  }

  async getOverview(workspaceId: string, period: string, platform?: string) {
    const days = period === '7d' ? 7 : period === '14d' ? 14 : period === '90d' ? 90 : 30;
    const since = new Date();
    since.setDate(since.getDate() - days);
    this.logger.log(`[Metrics] getOverview workspaceId=${workspaceId} period=${period} days=${days} since=${since.toISOString()}`);

    const platformFilter = platform ? { platform } : {};
    const platforms = platform
      ? [platform]
      : ['INSTAGRAM', 'FACEBOOK', 'YOUTUBE', 'TIKTOK', 'TWITTER'];

    // Run all queries in parallel
    const [postRows, currentMetrics, startMetrics] = await Promise.all([
      // Posts within the period — publishedAt preferred, falls back to recordedAt for null
      this.prisma.postAnalytics.findMany({
        where: { workspaceId, ...platformFilter, ...this.postDateFilter(since) },
      }),
      // Current (latest-ever) follower count per platform — not date-filtered
      Promise.all(
        platforms.map((p) =>
          this.prisma.platformMetrics.findFirst({
            where: { workspaceId, platform: p },
            orderBy: { recordedAt: 'desc' },
          }),
        ),
      ),
      // Oldest record per platform within the period — used as the start baseline
      Promise.all(
        platforms.map((p) =>
          this.prisma.platformMetrics.findFirst({
            where: { workspaceId, platform: p, recordedAt: { gte: since } },
            orderBy: { recordedAt: 'asc' }, // oldest in period = baseline
          }),
        ),
      ),
    ]);

    // Build per-platform maps
    const currentMap = new Map<string, number>();
    const startMap   = new Map<string, number>();
    for (let i = 0; i < platforms.length; i++) {
      const cur  = currentMetrics[i];
      const start = startMetrics[i];
      if (cur)   currentMap.set(platforms[i], cur.followersCount);
      if (start) startMap.set(platforms[i], start.followersCount);
    }

    // Follower totals
    const totalFollowers = [...currentMap.values()].reduce((s, v) => s + v, 0);
    const startFollowers = [...startMap.values()].reduce((s, v) => s + v, 0);
    const newFollowers   = totalFollowers - startFollowers;
    const growthPct      = startFollowers > 0
      ? +((newFollowers / startFollowers) * 100).toFixed(2)
      : 0;

    // Post aggregates
    const totalPosts      = postRows.length;
    const totalLikes      = postRows.reduce((s, p) => s + p.likes, 0);
    const totalComments   = postRows.reduce((s, p) => s + p.comments, 0);
    const totalReach      = postRows.reduce((s, p) => s + p.reach, 0);
    const totalImpressions= postRows.reduce((s, p) => s + p.impressions, 0);
    const avgEngagement   = totalPosts > 0
      ? postRows.reduce((s, p) => s + (p.engagementRate ?? 0), 0) / totalPosts
      : 0;

    this.logger.log(
      `[Metrics] overview result: totalFollowers=${totalFollowers} newFollowers=${newFollowers} growthPct=${growthPct}% totalPosts=${totalPosts}`,
    );

    return {
      period,
      totalFollowers,
      newFollowers,
      growthPct,
      totalPosts,
      totalLikes,
      totalComments,
      totalReach,
      totalImpressions,
      avgEngagementRate: avgEngagement,
      byPlatform: Object.fromEntries(
        platforms
          .filter((p) => currentMap.has(p))
          .map((p) => [p, { platform: p, followersCount: currentMap.get(p)! }]),
      ),
    };
  }
}
