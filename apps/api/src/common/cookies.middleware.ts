import type { Request, Response, NextFunction } from 'express';

/**
 * Parses the `Cookie` header into `req.cookies` (no extra dependency).
 *
 * AuthGuard reads the session from `req.cookies['auth-token']`, which is where the web app's
 * httpOnly login cookie lives. Without this, Express leaves `req.cookies` undefined, every
 * browser request is rejected with 401 and the Meta OAuth callback (a plain browser redirect)
 * can never be authenticated.
 */
export function parseCookieHeader(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue; // first occurrence wins, like cookie-parser
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function cookiesMiddleware(req: Request, _res: Response, next: NextFunction): void {
  (req as Request & { cookies?: Record<string, string> }).cookies = parseCookieHeader(req.headers.cookie);
  next();
}
