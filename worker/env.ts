import type { Team } from './team';

export interface Env {
  ASSETS: Fetcher;
  TEAM: DurableObjectNamespace<Team>;
  // Secrets (wrangler secret put / .dev.vars). Never commit these.
  TEAM_PASSCODE: string;
  SESSION_SECRET: string;
  /** Part of the session signing key. Change it to sign everyone out; changing TEAM_PASSCODE doesn't. */
  SESSION_SEED?: string;
  /** One-time code that lets someone make themselves admin (Settings → Team → "I have an admin code"). */
  ADMIN_CODE?: string;
  // Phase 2, optional: Cloudflare Realtime TURN key.
  TURN_KEY_ID?: string;
  TURN_KEY_API_TOKEN?: string;
  // Phase 2, optional: Web Push (VAPID). Public key is base64url raw P-256 point, private key is base64url "d".
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}
