import {
  Controller, Get, Post, Delete, Query, Param, Body, Res, UseGuards, HttpException, HttpStatus, ForbiddenException, Logger,
} from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { ActiveWorkspace } from '../workspaces/active-workspace.decorator.js';
import { WorkspaceGuard } from '../workspaces/workspace.guard.js';
import type { Response } from 'express';
import { PrismaService, encryptToken, decryptToken } from '@socialdrop/prisma';
import { IntegrationManager, GRAPH_API_BASE, graphFetch } from '@socialdrop/integrations';
import { MetaConnectService } from './meta-connect.service.js';
import { Platform } from '@socialdrop/shared';

@ApiTags('integrations')
@Controller('integrations')
export class IntegrationsController {
  private readonly logger = new Logger(IntegrationsController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly integrationManager: IntegrationManager,
    private readonly metaConnect: MetaConnectService,
  ) {}

  @Get('available')
  @ApiOperation({ summary: 'List all available platforms' })
  getAvailable() {
    return this.integrationManager.getAllProviders().map((p) => ({
      platform: p.platform,
      name: p.name,
    }));
  }

  @Get()
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'List connected integrations for the active workspace' })
  async getUserIntegrations(@ActiveWorkspace() workspaceId: string) {
    return this.prisma.integration.findMany({
      where: { workspaceId },
      select: {
        id: true,
        platform: true,
        accountName: true,
        profileId: true,
        tokenExpiry: true,
        needsReauth: true,
        createdAt: true,
      },
    });
  }

  /**
   * Returns the provider's login URL as JSON. The web app calls this with its normal headers
   * (X-Workspace-Id + session cookie) and then navigates the browser to `url` — a plain
   * <a href> to /connect cannot send X-Workspace-Id, so it was always rejected.
   * Facebook and Instagram share the single Meta login (6 App Review permissions).
   */
  @Get('connect-url')
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'Get the OAuth login URL for a platform (JSON)' })
  connectUrl(@Query('platform') platform: string, @ActiveWorkspace() workspaceId: string) {
    if (!platform) throw new HttpException('platform is required', HttpStatus.BAD_REQUEST);
    const platformEnum = platform.toUpperCase() as Platform;
    const isMeta = platformEnum === 'FACEBOOK' || platformEnum === 'INSTAGRAM';
    const target = isMeta ? ('FACEBOOK' as Platform) : platformEnum;
    if (!this.integrationManager.hasProvider(target)) {
      throw new HttpException(`Unknown platform: ${platform}`, HttpStatus.BAD_REQUEST);
    }
    return { url: this.integrationManager.getProvider(target).generateAuthUrl(workspaceId) };
  }

  @Get('connect')
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'Start OAuth flow or save static env credentials for a platform' })
  async connect(
    @Query('platform') platform: string,
    @ActiveWorkspace() workspaceId: string,
    @Res() res: Response,
  ) {
    if (!platform) {
      throw new HttpException('platform is required', HttpStatus.BAD_REQUEST);
    }

    const platformEnum = platform.toUpperCase() as Platform;
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:3000';

    // Legacy shortcut: saves a fixed token from .env instead of opening Meta's login.
    // OFF by default so "Connect" always opens the official Facebook Login dialog
    // (required for Meta App Review). Set META_STATIC_CONNECT=true to restore it.
    const staticCreds = process.env.META_STATIC_CONNECT === 'true'
      ? await this.resolveStaticCredentials(platformEnum)
      : null;
    if (staticCreds) {
      await this.prisma.integration.upsert({
        where: {
          workspaceId_platform_profileId: {
            workspaceId,
            platform: platformEnum,
            profileId: staticCreds.profileId,
          },
        },
        update: {
          accessToken: encryptToken(staticCreds.accessToken),
          accountName: staticCreds.accountName,
          needsReauth: false,
        },
        create: {
          workspaceId,
          platform: platformEnum,
          accessToken: encryptToken(staticCreds.accessToken),
          profileId: staticCreds.profileId,
          accountName: staticCreds.accountName,
        },
      });
      return res.redirect(`${frontendUrl}/integrations?connected=${platform}`);
    }

    // OAuth flow for platforms without static credentials
    if (!this.integrationManager.hasProvider(platformEnum)) {
      throw new HttpException(`Unknown platform: ${platform}`, HttpStatus.BAD_REQUEST);
    }

    // Facebook and Instagram share ONE Meta login (6 permissions); the page + Instagram
    // account are chosen after the redirect. Both tiles therefore use the same dialog.
    const isMeta = platformEnum === 'FACEBOOK' || platformEnum === 'INSTAGRAM';
    const provider = this.integrationManager.getProvider(isMeta ? ('FACEBOOK' as Platform) : platformEnum);
    // workspaceId travels through the OAuth `state` param — it's the only
    // way to recover tenant context on the callback, since that's an
    // external redirect and won't carry our X-Workspace-Id header.
    const authUrl = provider.generateAuthUrl(workspaceId);
    res.redirect(authUrl);
  }

  private async resolveStaticCredentials(
    platform: Platform,
  ): Promise<{ profileId: string; accessToken: string; accountName: string } | null> {
    const env = process.env;

    if (
      (platform === 'FACEBOOK' || platform === 'INSTAGRAM') &&
      env.FACEBOOK_ACCESS_TOKEN &&
      env.FACEBOOK_PAGE_ID &&
      !env.FACEBOOK_ACCESS_TOKEN.startsWith('PLACEHOLDER')
    ) {
      // Always exchange user token → page access token so posting works
      const pageId = env.FACEBOOK_PAGE_ID;
      const userToken = env.FACEBOOK_ACCESS_TOKEN;
      let pageToken = userToken;
      let pageName = platform === 'FACEBOOK' ? 'Facebook Page' : 'Instagram Business';

      try {
        const r = await graphFetch(
          `${GRAPH_API_BASE}/${pageId}?fields=access_token,name&access_token=${userToken}`,
        );
        if (r.ok) {
          const d = await r.json() as { access_token?: string; name?: string };
          if (d.access_token) { pageToken = d.access_token; }
          if (d.name && platform === 'FACEBOOK') { pageName = d.name; }
        }
      } catch { /* use original token if exchange fails */ }

      if (platform === 'FACEBOOK') {
        return { profileId: pageId, accessToken: pageToken, accountName: pageName };
      }
      // INSTAGRAM uses the same page token but with the Instagram account ID
      if (env.INSTAGRAM_ACCOUNT_ID) {
        return { profileId: env.INSTAGRAM_ACCOUNT_ID, accessToken: pageToken, accountName: 'Instagram Business' };
      }
    }

    return null;
  }

  @Get(':platform/callback')
  @ApiOperation({ summary: 'OAuth callback handler for a platform' })
  async callback(
    @Param('platform') platform: string,
    @Query('code') code: string,
    @Query('state') workspaceId: string,
    @Query('error') oauthError: string | undefined,
    @CurrentUser() userId: string,
    @Res() res: Response,
  ) {
    const frontendUrl = process.env.FRONTEND_URL ?? 'http://localhost:4200';

    // The user pressed "Cancel" on the Meta dialog.
    if (oauthError) {
      return res.redirect(`${frontendUrl}/integrations?error=denied`);
    }
    if (!code || !workspaceId) {
      throw new HttpException('Missing code or state', HttpStatus.BAD_REQUEST);
    }

    // Manual membership check — this is an external redirect from the OAuth
    // provider, so it carries no X-Workspace-Id header for WorkspaceGuard.
    const membership = await this.prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
    });
    if (!membership) throw new ForbiddenException('Not a member of this workspace');

    const platformEnum = platform.toUpperCase() as Platform;

    // Facebook + Instagram: one Meta login → list pages (/me/accounts) → user picks one.
    if (platformEnum === 'FACEBOOK' || platformEnum === 'INSTAGRAM') {
      try {
        const redirectUri = platformEnum === 'INSTAGRAM'
          ? (process.env.INSTAGRAM_REDIRECT_URI ?? this.metaConnect.redirectUri)
          : this.metaConnect.redirectUri;
        const userToken = await this.metaConnect.exchangeCode(code, redirectUri);
        const pages = await this.metaConnect.listPages(userToken);

        if (pages.length === 0) {
          return res.redirect(`${frontendUrl}/integrations?error=no_pages`);
        }
        if (pages.length === 1) {
          await this.metaConnect.savePage(workspaceId, pages[0]);
          return res.redirect(`${frontendUrl}/integrations?connected=${platform}`);
        }
        const pendingId = await this.metaConnect.createPending(workspaceId, pages);
        return res.redirect(`${frontendUrl}/integrations?select=${pendingId}`);
      } catch (err) {
        this.logger.error(`[Meta] connect callback failed: ${(err as Error).message}`);
        return res.redirect(`${frontendUrl}/integrations?error=meta_login`);
      }
    }

    const provider = this.integrationManager.getProvider(platformEnum);

    const authResult = await provider.authenticate(code, workspaceId);

    await this.prisma.integration.upsert({
      where: {
        workspaceId_platform_profileId: {
          workspaceId,
          platform: platformEnum,
          profileId: authResult.profileId,
        },
      },
      update: {
        accessToken: encryptToken(authResult.accessToken),
        refreshToken: authResult.refreshToken ? encryptToken(authResult.refreshToken) : authResult.refreshToken,
        tokenExpiry: authResult.tokenExpiry,
        accountName: authResult.accountName,
        needsReauth: false,
      },
      create: {
        workspaceId,
        platform: platformEnum,
        accessToken: encryptToken(authResult.accessToken),
        refreshToken: authResult.refreshToken ? encryptToken(authResult.refreshToken) : authResult.refreshToken,
        tokenExpiry: authResult.tokenExpiry,
        profileId: authResult.profileId,
        accountName: authResult.accountName,
      },
    });

    res.redirect(`${frontendUrl}/integrations?connected=${platform}`);
  }

  @Get('meta/pending/:id')
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'Pages (and Instagram accounts) the user can pick after Meta login' })
  async pendingPages(@Param('id') id: string, @ActiveWorkspace() workspaceId: string) {
    return this.metaConnect.getPendingOptions(id, workspaceId);
  }

  @Post('meta/select')
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'Save the page (and linked Instagram account) the user picked' })
  async selectPage(
    @Body() body: { pendingId: string; pageId: string },
    @ActiveWorkspace() workspaceId: string,
  ) {
    if (!body?.pendingId || !body?.pageId) {
      throw new HttpException('pendingId and pageId are required', HttpStatus.BAD_REQUEST);
    }
    return this.metaConnect.selectPending(body.pendingId, body.pageId, workspaceId);
  }

  @Get(':id/status')
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'Verify if an integration token is still valid' })
  async checkStatus(@Param('id') id: string, @ActiveWorkspace() workspaceId: string) {
    const integration = await this.prisma.integration.findFirst({
      where: { id, workspaceId },
      select: { id: true, platform: true, accountName: true, tokenExpiry: true, needsReauth: true },
    });
    if (!integration) throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);

    const isExpired = integration.tokenExpiry
      ? integration.tokenExpiry.getTime() < Date.now()
      : false;

    return {
      id: integration.id,
      platform: integration.platform,
      accountName: integration.accountName,
      isExpired,
      tokenExpiry: integration.tokenExpiry,
      needsReauth: integration.needsReauth,
    };
  }

  @Get(':id/permissions')
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'List Meta permissions actually granted for a connected account' })
  async checkPermissions(@Param('id') id: string, @ActiveWorkspace() workspaceId: string) {
    const integration = await this.prisma.integration.findFirst({
      where: { id, workspaceId },
      select: { id: true, platform: true, accessToken: true },
    });
    if (!integration) throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);
    if (integration.platform !== 'FACEBOOK' && integration.platform !== 'INSTAGRAM') {
      return { granted: [], declined: [], note: 'Permission listing only applies to Meta platforms' };
    }

    try {
      const res = await graphFetch(
        `${GRAPH_API_BASE}/me/permissions?access_token=${decryptToken(integration.accessToken)}`,
      );
      const data = await res.json() as { data?: Array<{ permission: string; status: 'granted' | 'declined' }> };
      const perms = data.data ?? [];
      return {
        granted: perms.filter((p) => p.status === 'granted').map((p) => p.permission),
        declined: perms.filter((p) => p.status === 'declined').map((p) => p.permission),
        hasMessagingScopes: perms.some(
          (p) => p.status === 'granted' && /messag|comment|engagement/.test(p.permission),
        ),
      };
    } catch {
      throw new HttpException('Could not fetch permissions from Meta', HttpStatus.BAD_GATEWAY);
    }
  }

  @Delete(':id')
  @UseGuards(WorkspaceGuard)
  @ApiOperation({ summary: 'Disconnect a platform integration' })
  async disconnect(@Param('id') id: string, @ActiveWorkspace() workspaceId: string) {
    const integration = await this.prisma.integration.findFirst({ where: { id, workspaceId } });
    if (!integration) throw new HttpException('Integration not found', HttpStatus.NOT_FOUND);

    await this.prisma.integration.delete({ where: { id } });
    return { message: 'Integration disconnected', id };
  }
}
