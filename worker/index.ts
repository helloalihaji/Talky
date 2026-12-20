import type { Env } from './env';
import { turnConfigured } from './turn';
import { pushConfigured } from './push';
export { Team } from './team';

const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(req);

    if (url.pathname === '/api/health') {
      return Response.json(
        {
          ok: true,
          configured: Boolean(env.TEAM_PASSCODE && env.SESSION_SECRET),
          turn: turnConfigured(env),
          push: pushConfigured(env),
          // Public key only; onboarding needs it to subscribe before the live connection starts.
          vapid: pushConfigured(env) ? env.VAPID_PUBLIC_KEY : null,
        },
        { headers: SECURITY_HEADERS },
      );
    }
    if (!env.TEAM_PASSCODE || !env.SESSION_SECRET) {
      return Response.json({ error: 'Talky is not configured yet (missing secrets).' }, { status: 503, headers: SECURITY_HEADERS });
    }
    // One team per deployment: every request goes to the same Durable Object.
    // Automated tests pass ?team=e2e-xxxx to get a throwaway, isolated channel instead.
    const testTeam = url.searchParams.get('team');
    const name = testTeam && /^e2e-[a-z0-9]{4,16}$/.test(testTeam) ? testTeam : 'team';
    const team = env.TEAM.get(env.TEAM.idFromName(name));
    return team.fetch(req);
  },
} satisfies ExportedHandler<Env>;
