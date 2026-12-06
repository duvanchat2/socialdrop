import { GRAPH_API_VERSION } from './graph-api.js';

/**
 * The exact permission set SocialDrop requests from Meta (App Review).
 * One login for Facebook + Instagram. Do NOT add business_management or any
 * messaging scope here — every extra permission must be justified in App Review.
 */
export const META_REVIEW_SCOPES = [
  'instagram_basic',
  'instagram_content_publish',
  'instagram_manage_insights',
  'pages_show_list',
  'pages_read_engagement',
  'pages_manage_posts',
] as const;

/** Official Facebook Login dialog URL (https://www.facebook.com/<version>/dialog/oauth). */
export function buildMetaAuthUrl(opts: { clientId: string; redirectUri: string; state: string }): string {
  const params = new URLSearchParams({
    client_id: opts.clientId,
    redirect_uri: opts.redirectUri,
    scope: META_REVIEW_SCOPES.join(','),
    response_type: 'code',
    state: opts.state,
  });
  return `https://www.facebook.com/${GRAPH_API_VERSION}/dialog/oauth?${params}`;
}
