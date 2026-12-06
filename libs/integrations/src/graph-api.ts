/** Single source of truth for the Meta Graph API version — see docs/prs/PR-20.md. Same version as the Creator OS Meta service (v25.0). */
export const GRAPH_API_VERSION = process.env.GRAPH_API_VERSION || 'v25.0';
export const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;
export const GRAPH_VIDEO_API_BASE = `https://graph-video.facebook.com/${GRAPH_API_VERSION}`;

import { createHmac } from 'node:crypto';

/** App Secret used to sign `appsecret_proof`. Read lazily so tests/env changes apply. */
function metaAppSecret(): string {
  return process.env.FACEBOOK_APP_SECRET || process.env.INSTAGRAM_APP_SECRET || process.env.META_APP_SECRET || '';
}

/** appsecret_proof = HMAC-SHA256(access_token, app_secret), hex. Returns '' when no secret is configured. */
export function appSecretProof(accessToken: string, secret = metaAppSecret()): string {
  if (!accessToken || !secret) return '';
  return createHmac('sha256', secret).update(accessToken).digest('hex');
}

const GRAPH_HOSTS = new Set(['graph.facebook.com', 'graph-video.facebook.com']);

/**
 * Adds `appsecret_proof` to a Graph API URL that carries an `access_token`.
 * No-op for non-Graph hosts, URLs without a token, URLs that already have a proof,
 * or when GRAPH_APPSECRET_PROOF=off / no App Secret is configured.
 */
export function withAppSecretProof(url: string): string {
  if (process.env.GRAPH_APPSECRET_PROOF === 'off') return url;
  let u: URL;
  try { u = new URL(url); } catch { return url; }
  if (!GRAPH_HOSTS.has(u.hostname)) return url;
  const token = u.searchParams.get('access_token');
  if (!token || u.searchParams.has('appsecret_proof')) return url;
  const proof = appSecretProof(token);
  if (!proof) return url;
  u.searchParams.set('appsecret_proof', proof);
  return u.toString();
}

/** True if the body says the proof was rejected (so callers can retry without it). */
export function isAppSecretProofError(text: string): boolean {
  return !!text && /appsecret_proof/i.test(text);
}

/** Meta's rate-limit error codes — https://developers.facebook.com/docs/graph-api/guides/error-handling */
const RATE_LIMIT_CODES = new Set([4, 17, 32, 613]);

/** True if a Graph API JSON response body carries one of Meta's rate-limit error codes. */
export function isMetaRateLimitBody(text: string): boolean {
  if (!text) return false;
  try {
    const parsed = JSON.parse(text) as { error?: { code?: number } };
    return parsed.error?.code != null && RATE_LIMIT_CODES.has(parsed.error.code);
  } catch {
    return false;
  }
}

/**
 * fetch() wrapper for Meta Graph API calls: retries with exponential backoff on
 * HTTP 429/5xx and on Meta's rate-limit error codes (4/17/32/613), which Graph
 * often returns with HTTP 200/400 instead of 429. Any other response (success
 * or non-rate-limit error) is returned as-is for the caller to parse — this
 * never throws on non-rate-limit errors, unlike SocialAbstract.throttledFetch.
 */
export async function graphFetch(url: string, options: RequestInit = {}, retries = 3): Promise<Response> {
  let last: Response | undefined;
  let signedUrl = withAppSecretProof(url);
  for (let attempt = 0; attempt < retries; attempt++) {
    let response = await fetch(signedUrl, options);
    if (signedUrl !== url && response.status === 400) {
      const body = await response.clone().text().catch(() => '');
      if (isAppSecretProofError(body)) {
        signedUrl = url; // proof rejected → retry once unsigned
        response = await fetch(url, options);
      }
    }
    last = response;
    let rateLimited = response.status === 429;

    if (!rateLimited && (response.status === 200 || response.status === 400)) {
      const body = await response.clone().text().catch(() => '');
      rateLimited = isMetaRateLimitBody(body);
    }

    if ((rateLimited || response.status >= 500) && attempt < retries - 1) {
      const delay = Math.pow(2, attempt) * 1000 + Math.random() * 500;
      await new Promise((resolve) => setTimeout(resolve, delay));
      continue;
    }

    return response;
  }
  return last as Response;
}
