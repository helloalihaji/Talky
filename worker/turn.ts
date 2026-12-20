import type { Env } from './env';
import type { RTCIceServerLike } from '../src/protocol';

const GOOGLE_STUN: RTCIceServerLike[] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];
const TTL_SECONDS = 48 * 3600;

let cache: { at: number; servers: RTCIceServerLike[] } | null = null;

export function turnConfigured(env: Env): boolean {
  return Boolean(env.TURN_KEY_ID && env.TURN_KEY_API_TOKEN);
}

/**
 * ICE servers for a client: Google STUN always, plus short-lived Cloudflare TURN
 * credentials minted on demand (cached briefly so a reconnect storm doesn't hammer the API).
 * The long-lived TURN key never leaves the Worker.
 */
export async function iceServers(env: Env): Promise<RTCIceServerLike[]> {
  if (!turnConfigured(env)) return GOOGLE_STUN;
  if (cache && Date.now() - cache.at < 10 * 60_000) return cache.servers;
  try {
    const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials/generate-ice-servers`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl: TTL_SECONDS }),
    });
    if (!res.ok) throw new Error(`TURN credentials HTTP ${res.status}`);
    const data = (await res.json()) as { iceServers: RTCIceServerLike | RTCIceServerLike[] };
    const list = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
    // Browsers block port 53; drop those URLs so ICE doesn't wait on them.
    const turn = list
      .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)) }))
      .filter((s) => s.urls.length > 0);
    const servers = [...GOOGLE_STUN, ...turn];
    cache = { at: Date.now(), servers };
    return servers;
  } catch (e) {
    console.warn('TURN unavailable, falling back to STUN only:', String(e));
    return GOOGLE_STUN;
  }
}
