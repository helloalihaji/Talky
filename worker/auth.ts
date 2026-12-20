import type { Env } from './env';
import { b64url, fromB64url, hmac, safeEqual } from './util';

// Session tokens: base64url(JSON payload) + "." + base64url(HMAC-SHA256).
// The signing key comes from SESSION_SECRET plus SESSION_SEED. SESSION_SEED is pinned separately from the
// passcode, so changing TEAM_PASSCODE only affects new joins and nobody is signed out (with join approval,
// signing everyone out would also sign out every admin). To sign everyone out on purpose, change SESSION_SEED.
// Older deployments without SESSION_SEED fall back to the passcode, as before.

interface Payload { m: string; iat: number }

async function signingKey(env: Env): Promise<string> {
  return b64url(await hmac(env.SESSION_SECRET, 'talky-session-v1\n' + (env.SESSION_SEED || env.TEAM_PASSCODE)));
}

export async function issueToken(env: Env, memberId: string): Promise<string> {
  const body = b64url(new TextEncoder().encode(JSON.stringify({ m: memberId, iat: Date.now() } satisfies Payload)));
  const sig = b64url(await hmac(await signingKey(env), body));
  return `${body}.${sig}`;
}

export async function verifyToken(env: Env, token: string | null | undefined): Promise<string | null> {
  if (!token || token.length > 512) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = b64url(await hmac(await signingKey(env), body));
  if (!(await safeEqual(sig, expected))) return null;
  try {
    const p = JSON.parse(new TextDecoder().decode(fromB64url(body))) as Payload;
    return typeof p.m === 'string' ? p.m : null;
  } catch {
    return null;
  }
}
