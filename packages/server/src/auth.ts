import crypto from 'node:crypto';
import type http from 'node:http';

export function applyCorsHeaders(
  res: http.ServerResponse,
  corsOrigin: string
): void {
  res.setHeader('Access-Control-Allow-Origin', corsOrigin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Authorization, Content-Type, If-Match, X-Requested-With'
  );
  res.setHeader('Access-Control-Expose-Headers', 'ETag, Content-Length, X-Vault-Path');
  res.setHeader('Access-Control-Max-Age', '86400');
}

export function verifyBearerToken(
  authHeader: string | undefined,
  expectedToken: string
): boolean {
  if (!authHeader || !expectedToken) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const provided = match[1].trim();

  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) {
    // Perform dummy comparison to keep timing uniform
    crypto.timingSafeEqual(Buffer.alloc(32), Buffer.alloc(32));
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}
