import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { Cron } from '@nestjs/schedule';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaService, encryptToken, decryptToken } from '@socialdrop/prisma';
import { IntegrationManager, RefreshTokenError, GRAPH_API_BASE, graphFetch } from '@socialdrop/integrations';
import { DebugLogService } from '../../debug/debug-log.service.js';
import { AlertsService } from '../../alerts/alerts.service.js';
import { DeadLetterService } from '../../alerts/dead-letter.service.js';

const DEBUG_USER = 'demo-user';
const UPLOAD_DIR = process.env.UPLOAD_DIRECTORY ?? 'uploads';

interface SchedulerJobData {
  type: 'scan' | 'publish' | 'sequence-step';
  postIntegrationId?: string;
  sequenceId?: string;
  contactAccountId?: string;
  platform?: string;
  message?: string;
  stepIndex?: number;
  workspaceId?: string;
}

interface DeleteMediaJobData {
  mediaUrls: string[];
}

// lockDuration: a publish (media container + polling) can take a while; a longer lock keeps BullMQ from
// declaring the job "stalled" and running it a second time (which double-posted to Instagram).
@Processor('post-scheduler', { lockDuration: 120_000 })
export class PostSchedulerProcessor extends WorkerHost implements OnModuleInit {
  private readonly logger = new Logger(PostSchedulerProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrationManager: IntegrationManager,
    @InjectQueue('post-scheduler') private readonly schedulerQueue: Queue,
    private readonly debugLog: DebugLogService,
    private readonly alerts: AlertsService,
    private readonly deadLetter: DeadLetterService,
  ) {
    super();
  }

  async onModuleInit() {
    const jobs = await this.schedulerQueue.getRepeatableJobs();
    if (!jobs.some(j => j.name === 'scan')) {
      await this.schedulerQueue.add('scan', { type: 'scan' }, { repeat: { every: 60_000 } });
      this.logger.log('[Scheduler] Recurring scan job registered (every 60s)');
    } else {
      this.logger.log('[Scheduler] Recurring scan job already active');
    }
  }

  async process(job: Job<SchedulerJobData | DeleteMediaJobData>): Promise<unknown> {
    // ─── Delayed media deletion ───────────────────────────────────────────
    if (job.name === 'delete-media') {
      return this.deleteMedia(job as Job<DeleteMediaJobData>);
    }

    // ─── Drip sequence step (DM) ───────────────────────────────────────────
    if (job.name === 'sequence-step') {
      return this.processSequenceStep(job as Job<SchedulerJobData>);
    }

    const data = job.data as SchedulerJobData;

    if (data.type === 'scan') {
      return this.scanScheduledPosts();
    }

    if (data.type === 'publish' && data.postIntegrationId) {
      return this.publishPost(data.postIntegrationId);
    }

    return null;
  }

  // ─── Drip sequence step ─────────────────────────────────────────────────
  private async processSequenceStep(job: Job<SchedulerJobData>): Promise<void> {
    const { sequenceId, contactAccountId, platform, message, workspaceId, stepIndex } = job.data;

    if (!sequenceId || !contactAccountId || !platform || !message || !workspaceId) {
      this.logger.error(`[Sequence] step job missing required fields: ${JSON.stringify(job.data)}`);
      return;
    }

    const integration = await this.prisma.integration.findFirst({
      where: { workspaceId, platform: platform as any },
    });

    if (!integration) {
      await this.debugLog.push(
        workspaceId, 'error', platform,
        `[Sequence] step ${stepIndex}: no ${platform} integration found for workspace — cannot DM ${contactAccountId}`,
      );
      await this.prisma.flowExecution.create({
        data: { flowId: sequenceId, triggeredBy: contactAccountId, triggerType: 'SEQUENCE', status: 'FAILED' },
      });
      return; // missing integration won't resolve itself on retry
    }

    try {
      const res = await graphFetch(`${GRAPH_API_BASE}/me/messages?access_token=${decryptToken(integration.accessToken)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ recipient: { id: contactAccountId }, message: { text: message } }),
      });

      if (!res.ok) {
        const body = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`);
      }

      await this.debugLog.push(workspaceId, 'log', platform, `[Sequence] step ${stepIndex} DM sent to ${contactAccountId}`);
      await this.prisma.flowExecution.create({
        data: { flowId: sequenceId, triggeredBy: contactAccountId, triggerType: 'SEQUENCE', status: 'COMPLETED' },
      });
    } catch (err) {
      const attemptsMade = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 1;
      await this.debugLog.push(
        workspaceId, 'error', platform,
        `[Sequence] step ${stepIndex} failed (attempt ${attemptsMade}/${maxAttempts}): ${(err as Error).message}`,
      );
      if (attemptsMade >= maxAttempts) {
        await this.prisma.flowExecution.create({
          data: { flowId: sequenceId, triggeredBy: contactAccountId, triggerType: 'SEQUENCE', status: 'FAILED' },
        });
        await this.deadLetter.record({
          workspaceId,
          queueName: 'post-scheduler',
          jobName: 'sequence-step',
          jobData: job.data as object,
          reason: (err as Error).message,
        });
        await this.alerts.notify(
          `🔴 Sequence step failed permanently (${attemptsMade}/${maxAttempts} attempts)\nsequence=${sequenceId}\nstep=${stepIndex}\nworkspace=${workspaceId}\nerror=${(err as Error).message}`,
        );
      }
      throw err; // let BullMQ retry per this job's backoff config
    }
  }

  // ─── Delete media files (called 24h after PUBLISHED) ──────────────────

  private async deleteMedia(job: Job<DeleteMediaJobData>): Promise<unknown> {
    const { mediaUrls } = job.data;
    let deleted = 0;

    for (const url of mediaUrls ?? []) {
      try {
        const filename = path.basename(url);
        const filePath = path.join(process.cwd(), UPLOAD_DIR, filename);
        if (fs.existsSync(filePath)) {
          fs.unlinkSync(filePath);
          this.logger.log(`Deleted media: ${filename}`);
          deleted++;
        }
      } catch (err: any) {
        this.logger.warn(`Could not delete ${url}: ${err.message}`);
      }
    }

    return { deleted, total: mediaUrls?.length ?? 0 };
  }

  // ─── Daily cleanup cron (3am) ─────────────────────────────────────────

  /**
   * Deletes any file in /uploads/ older than 48h that is NOT referenced by
   * a PENDING, SCHEDULED, or DRAFT post media record.
   */
  @Cron('0 3 * * *')
  async cleanupOrphanedFiles(): Promise<void> {
    const uploadsDir = path.join(process.cwd(), UPLOAD_DIR);

    let files: string[];
    try {
      files = fs.readdirSync(uploadsDir);
    } catch {
      this.logger.warn('[Cleanup] Could not read uploads dir');
      return;
    }

    const cutoff = Date.now() - 48 * 60 * 60 * 1000; // 48h ago
    let cleaned = 0;

    for (const file of files) {
      try {
        const filePath = path.join(uploadsDir, file);
        const stat = fs.statSync(filePath);

        if (stat.mtimeMs >= cutoff) continue; // too new

        // Check if any active post references this file
        const inUse = await this.prisma.media.findFirst({
          where: {
            url: { endsWith: `/${file}` },
            post: {
              status: { in: ['PENDING', 'SCHEDULED', 'DRAFT'] },
            },
          },
        });

        if (!inUse) {
          fs.unlinkSync(filePath);
          this.logger.log(`[Cleanup] Deleted orphaned: ${file}`);
          cleaned++;
        }
      } catch (err: any) {
        this.logger.warn(`[Cleanup] Error processing ${file}: ${err.message}`);
      }
    }

    this.logger.log(`[Cleanup] Done — removed ${cleaned} orphaned file(s)`);
  }

  // ─── Scheduler ────────────────────────────────────────────────────────

  private async scanScheduledPosts() {
    this.logger.log(`[Scheduler] Scanning at ${new Date().toISOString()}, checking pending posts...`);
    const pendingPosts = await this.prisma.postIntegration.findMany({
      where: {
        status: 'PENDING',
        post: {
          scheduledAt: { lte: new Date() },
          status: 'SCHEDULED',
        },
      },
      include: { post: true, integration: true },
    });

    this.logger.log(`Found ${pendingPosts.length} posts ready to publish`);
    if (pendingPosts.length > 0) {
      await this.debugLog.push(DEBUG_USER, 'log', 'Scheduler', `Scan found ${pendingPosts.length} post(s) ready to publish`);
    }

    for (const pi of pendingPosts) {
      await this.prisma.postIntegration.update({
        where: { id: pi.id },
        data: { status: 'PUBLISHING' },
      });

      await this.schedulerQueue.add('publish', {
        type: 'publish',
        postIntegrationId: pi.id,
      });
    }

    return { scanned: pendingPosts.length };
  }

  /**
   * Idempotent entry point for publishing one PostIntegration. The same job can be delivered twice
   * (BullMQ stalled-job recovery, duplicate enqueue), and publishing is not idempotent on Meta's side:
   * a second run creates a second Instagram post. Two guards:
   *  1. already published (status PUBLISHED or a stored platformPostId) -> skip;
   *  2. a short Redis lock per PostIntegration so two concurrent runs cannot both publish.
   * The lock is always released, so a failed attempt can still be retried by BullMQ or the scanner.
   */
  private async publishPost(postIntegrationId: string) {
    const current = await this.prisma.postIntegration.findUnique({
      where: { id: postIntegrationId },
      select: { status: true, platformPostId: true },
    });
    if (current && (current.status === 'PUBLISHED' || current.platformPostId)) {
      this.logger.warn(`[Scheduler] Skipping duplicate publish: postIntegration=${postIntegrationId} is already published (${current.platformPostId ?? 'no id'})`);
      return;
    }

    const client = await this.schedulerQueue.client;
    const lockKey = `publish-lock:${postIntegrationId}`;
    const acquired = await client.set(lockKey, String(Date.now()), 'EX', 300, 'NX');
    if (acquired !== 'OK') {
      this.logger.warn(`[Scheduler] Skipping publish: another worker is already publishing postIntegration=${postIntegrationId}`);
      return;
    }
    try {
      await this.doPublishPost(postIntegrationId);
    } finally {
      await client.del(lockKey).catch(() => undefined);
    }
  }

  private async doPublishPost(postIntegrationId: string) {
    const pi = await this.prisma.postIntegration.findUniqueOrThrow({
      where: { id: postIntegrationId },
      include: {
        post: { include: { media: true } },
        integration: true,
      },
    });

    const platform = pi.integration.platform;
    const workspaceId = pi.post.workspaceId;
    const mediaUrls = pi.post.media.map((m) => m.url);

    await this.debugLog.push(workspaceId, 'log', platform,
      `[${platform}] Starting publish for postId=${pi.postId} | media=${mediaUrls.join(', ') || 'none'}`);

    const provider = this.integrationManager.getProvider(platform);

    // Pre-emptively refresh token if expired or about to expire within 5 minutes
    let accessToken = decryptToken(pi.integration.accessToken);
    const refreshToken = pi.integration.refreshToken ? decryptToken(pi.integration.refreshToken) : pi.integration.refreshToken;
    const tokenExpiry = pi.integration.tokenExpiry;
    const fiveMinutes = 5 * 60 * 1000;

    if (tokenExpiry) {
      const msLeft = tokenExpiry.getTime() - Date.now();
      await this.debugLog.push(workspaceId, 'log', platform,
        `[${platform}] Token expiry: ${tokenExpiry.toISOString()} (${Math.round(msLeft / 1000 / 60)} min left)`);
    } else {
      await this.debugLog.push(workspaceId, 'warn', platform, `[${platform}] No token expiry date stored`);
    }

    if (refreshToken && tokenExpiry && tokenExpiry.getTime() - Date.now() < fiveMinutes) {
      this.logger.warn(
        `[Scheduler] Token for ${platform} integration=${pi.integration.id} ` +
        `is expired or expiring soon (expiry=${tokenExpiry.toISOString()}). Refreshing...`,
      );
      await this.debugLog.push(workspaceId, 'warn', platform,
        `[${platform}] Token expired/expiring — refreshing (integration=${pi.integration.id})`);
      try {
        const refreshed = await provider.refreshToken(refreshToken);
        accessToken = refreshed.accessToken;
        await this.prisma.integration.update({
          where: { id: pi.integration.id },
          data: {
            accessToken: encryptToken(refreshed.accessToken),
            ...(refreshed.refreshToken && { refreshToken: encryptToken(refreshed.refreshToken) }),
            ...(refreshed.tokenExpiry && { tokenExpiry: refreshed.tokenExpiry }),
          },
        });
        this.logger.log(`[Scheduler] Token refreshed for integration=${pi.integration.id}`);
        await this.debugLog.push(workspaceId, 'log', platform, `[${platform}] Token refreshed successfully`);
      } catch (err) {
        const msg = (err as Error).message;
        this.logger.error(`[Scheduler] Pre-emptive token refresh failed for integration=${pi.integration.id}: ${msg}`);
        await this.debugLog.push(workspaceId, 'error', platform, `[${platform}] Token refresh failed: ${msg}`, String(err));
        // Continue with existing token — let the actual request fail and handle below
      }
    }

    await this.debugLog.push(workspaceId, 'log', platform,
      `[${platform}] Calling provider.post() | content="${pi.post.content.slice(0, 80)}..." | mediaUrls=${JSON.stringify(mediaUrls)}`);

    // Pull metadata from the post's JSON blob (YouTube fields + instagramType)
    const postMeta = (pi.post as any).metadata as {
      youtube?: { title?: string; description?: string; tags?: string[] };
      instagramType?: 'POST' | 'REEL' | 'STORY';
    } | null;
    const postContent = {
      text: pi.post.content,
      mediaUrls,
      mediaType: pi.post.media[0]?.mediaType as 'VIDEO' | 'IMAGE' | undefined,
      ...(pi.integration.profileId && { profileId: pi.integration.profileId }),
      ...(postMeta?.instagramType && { instagramType: postMeta.instagramType }),
      ...(postMeta?.youtube && { metadata: { youtube: postMeta.youtube } }),
    };

    try {
      const result = await provider.post(accessToken, postContent);

      await this.prisma.postIntegration.update({
        where: { id: postIntegrationId },
        data: {
          status: 'PUBLISHED',
          platformPostId: result.platformPostId,
          publishedAt: new Date(),
        },
      });

      await this.updatePostStatus(pi.postId, mediaUrls);

      this.logger.log(`Published to ${platform}: ${result.platformPostId}`);
      await this.debugLog.push(workspaceId, 'log', platform,
        `[${platform}] ✓ Published successfully — platformPostId=${result.platformPostId}`);
    } catch (error) {
      let finalError = error as Error;
      await this.debugLog.push(workspaceId, 'error', platform,
        `[${platform}] ✗ publish failed: ${finalError.message}`, finalError.stack);

      // On 401: try to refresh token once and retry the post
      if (error instanceof RefreshTokenError && refreshToken) {
        this.logger.warn(`[Scheduler] 401 received for integration=${pi.integration.id}, attempting token refresh...`);
        await this.debugLog.push(workspaceId, 'warn', platform,
          `[${platform}] 401 Unauthorized — attempting token refresh for integration=${pi.integration.id}`);
        try {
          const refreshed = await provider.refreshToken(refreshToken);
          await this.prisma.integration.update({
            where: { id: pi.integration.id },
            data: {
              accessToken: encryptToken(refreshed.accessToken),
              ...(refreshed.refreshToken && { refreshToken: encryptToken(refreshed.refreshToken) }),
              ...(refreshed.tokenExpiry && { tokenExpiry: refreshed.tokenExpiry }),
            },
          });
          this.logger.log(`[Scheduler] Token refreshed, retrying post for integration=${pi.integration.id}`);
          await this.debugLog.push(workspaceId, 'log', platform,
            `[${platform}] Token refreshed, retrying publish...`);

          const result = await provider.post(refreshed.accessToken, postContent);

          await this.prisma.postIntegration.update({
            where: { id: postIntegrationId },
            data: {
              status: 'PUBLISHED',
              platformPostId: result.platformPostId,
              publishedAt: new Date(),
            },
          });

          await this.updatePostStatus(pi.postId, mediaUrls);
          this.logger.log(`Published to ${platform} after token refresh: ${result.platformPostId}`);
          await this.debugLog.push(workspaceId, 'log', platform,
            `[${platform}] ✓ Published after token refresh — platformPostId=${result.platformPostId}`);
          return;
        } catch (refreshErr) {
          const msg = (refreshErr as Error).message;
          this.logger.error(`[Scheduler] Token refresh and retry failed for integration=${pi.integration.id}: ${msg}`);
          await this.debugLog.push(workspaceId, 'error', platform,
            `[${platform}] Token refresh + retry failed: ${msg}`, String(refreshErr));
          finalError = refreshErr as Error;

          // Refresh itself failed after a 401 — the stored refresh token is no longer
          // usable, so the account needs to be reconnected via OAuth.
          await this.prisma.integration.update({
            where: { id: pi.integration.id },
            data: { needsReauth: true },
          });
          await this.debugLog.pushCritical(workspaceId, 'error', platform,
            `[${platform}] Integration needs reauth: ${msg}`, String(refreshErr));
          await this.alerts.notify(
            `⚠️ ${platform} integration needs reconnecting\nintegration=${pi.integration.id}\nworkspace=${workspaceId}\nerror=${msg}`,
          );
        }
      }

      const retryCount = pi.post.retryCount + 1;
      const maxRetries = 3;

      await this.prisma.postIntegration.update({
        where: { id: postIntegrationId },
        data: {
          status: retryCount >= maxRetries ? 'ERROR' : 'PENDING',
          errorMessage: finalError.message,
        },
      });

      await this.prisma.post.update({
        where: { id: pi.postId },
        data: { retryCount },
      });

      this.logger.error(`Failed to publish to ${platform}: ${finalError.message}`);
      if (retryCount >= maxRetries) {
        await this.debugLog.pushCritical(workspaceId, 'error', platform,
          `[${platform}] Final failure (retry ${retryCount}/${maxRetries}): ${finalError.message}`,
          finalError.stack);
      } else {
        await this.debugLog.push(workspaceId, 'error', platform,
          `[${platform}] Final failure (retry ${retryCount}/${maxRetries}): ${finalError.message}`,
          finalError.stack);
      }

      if (retryCount >= maxRetries) {
        await this.updatePostStatus(pi.postId, mediaUrls);
        await this.deadLetter.record({
          workspaceId,
          queueName: 'post-scheduler',
          jobName: 'publish',
          jobData: { type: 'publish', postIntegrationId },
          reason: finalError.message,
        });
        await this.alerts.notify(
          `🔴 Post publish failed permanently (${retryCount}/${maxRetries} attempts)\nplatform=${platform}\npostIntegrationId=${postIntegrationId}\nworkspace=${workspaceId}\nerror=${finalError.message}`,
        );
      }
    }
  }

  /**
   * Called when all integrations for a post are done.
   * If the post becomes PUBLISHED, enqueue a delayed media deletion (24h).
   */
  private async updatePostStatus(postId: string, mediaUrls: string[] = []) {
    const allIntegrations = await this.prisma.postIntegration.findMany({
      where: { postId },
    });

    const allDone = allIntegrations.every(
      (i) => i.status === 'PUBLISHED' || i.status === 'ERROR',
    );

    if (allDone) {
      const hasError = allIntegrations.some((i) => i.status === 'ERROR');
      await this.prisma.post.update({
        where: { id: postId },
        data: {
          status: hasError ? 'ERROR' : 'PUBLISHED',
          publishedAt: hasError ? null : new Date(),
        },
      });

      // Delete media files 5 minutes after successful publish (enough time for CDN caching)
      if (!hasError && mediaUrls.length > 0) {
        await this.schedulerQueue.add(
          'delete-media',
          { mediaUrls },
          { delay: 5 * 60 * 1000 }, // 5 minutes
        );
        this.logger.log(`[Scheduler] Media deletion scheduled in 5min for ${mediaUrls.length} file(s) (post ${postId})`);
      }
    }
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job, error: Error): void {
    this.logger.error(`Post scheduler job ${job.id} failed: ${error.message}`, error.stack);
  }
}
