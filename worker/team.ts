import { DurableObject } from 'cloudflare:workers';
import type { Env } from './env';
import type { Action, Availability, ClientMsg, Group, Invite, JoinRequest, Member, PeerInfo, PushSubJSON, ServerMsg, TeamState } from '../src/protocol';
import { CLOSE_AUTH, CLOSE_REPLACED, FUN_EMOJI, FUN_EMOJI_MAX, FUN_EMOJI_WINDOW_MS, FUN_SOUND_GAP_MS, FUN_SOUNDS, VOICE_FX, WS_PROTOCOL } from '../src/protocol';
import { issueToken, verifyToken } from './auth';
import { randomId, safeEqual } from './util';
import { iceServers, turnConfigured } from './turn';
import { pushConfigured, sendPush } from './push';

/** Per-socket state that survives hibernation. */
interface Attachment {
  mid: string;
  pid: string;
  hidden: boolean;
  since: number;
  lastMsg: number;
}

const HEARTBEAT_CHECK_MS = 30_000;
const STALE_AFTER_MS = 45_000;
const PUSH_THROTTLE_MS = 45_000;
const NUDGE_THROTTLE_MS = 60_000;
/** Do not disturb is available to everyone. (Set false to switch it off for everyone again.) */
const DND_ENABLED = true;
const MAX_PHOTO_CHARS = 60_000;
const MAX_PENDING = 20;
const MAX_GROUPS = 50;
/** Instant groups (made by picking several people and talking) disappear after this much quiet. */
const INSTANT_TTL_MS = 10 * 60_000;
const MAX_INSTANT = 60;
/** Most people a team can have (an invite link that leaks can't fill the team without limit). */
const MAX_MEMBERS = 100;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PID_RE = /^[A-Za-z0-9_-]{8,40}$/;
/** Join-request tokens are ordinary signed tokens whose subject starts with this prefix. */
const REQ_PREFIX = 'req:';

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });

class ActionError extends Error {}

export class Team extends DurableObject<Env> {
  private sql: SqlStorage;
  /** Failed passcode / admin-code attempts per IP (in memory; resets if the object is evicted, which is fine). */
  private failures = new Map<string, { n: number; until: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS members (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, color TEXT NOT NULL,
      photo TEXT, status TEXT NOT NULL DEFAULT 'available', created INTEGER NOT NULL, last_seen INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS push_subs (
      endpoint TEXT PRIMARY KEY, member_id TEXT NOT NULL, sub TEXT NOT NULL, created INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS join_requests (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL, color TEXT NOT NULL, photo TEXT,
      status TEXT NOT NULL DEFAULT 'pending', member_id TEXT, created INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS groups (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, owner TEXT, created INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS group_members (
      group_id TEXT NOT NULL, member_id TEXT NOT NULL, PRIMARY KEY (group_id, member_id))`);
    this.sql.exec('CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS invites (
      code TEXT PRIMARY KEY, group_id TEXT NOT NULL, created_by TEXT NOT NULL, created INTEGER NOT NULL,
      expires INTEGER NOT NULL, used_by TEXT)`);
    // v2 migration: admin flag on members.
    const cols = this.sql.exec<{ name: string }>('PRAGMA table_info(members)').toArray().map((c) => c.name);
    if (!cols.includes('admin')) this.sql.exec('ALTER TABLE members ADD COLUMN admin INTEGER NOT NULL DEFAULT 0');
    // v5 migration: remember who uses the installed app.
    if (!cols.includes('installed')) this.sql.exec('ALTER TABLE members ADD COLUMN installed INTEGER NOT NULL DEFAULT 0');
    // v4 migration: join requests remember the invite they came through.
    const rcols = this.sql.exec<{ name: string }>('PRAGMA table_info(join_requests)').toArray().map((c) => c.name);
    if (!rcols.includes('invite_group')) {
      this.sql.exec('ALTER TABLE join_requests ADD COLUMN invite_group TEXT');
      this.sql.exec('ALTER TABLE join_requests ADD COLUMN invited_by TEXT');
    }
    // v3 migration: talking always happens inside a group. Put everyone who is on the team today into a
    // starting group called "Team" (once), so nobody loses the people they could talk to before.
    if (!this.sql.exec('SELECT 1 FROM meta WHERE key = ?', 'groups-v3').toArray().length) {
      const everyone = this.sql.exec<{ id: string }>('SELECT id FROM members').toArray();
      if (everyone.length) {
        const gid = randomId();
        this.sql.exec('INSERT INTO groups (id, name, owner, created) VALUES (?, ?, NULL, ?)', gid, 'Team', 0);
        for (const m of everyone) this.sql.exec('INSERT OR IGNORE INTO group_members (group_id, member_id) VALUES (?, ?)', gid, m.id);
      }
      this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', 'groups-v3', String(Date.now()));
    }
    // v6: invite links are reusable (one per member per group, until reset) and join straight into the group.
    // Group memberships remember who added each person (they, or an admin, may remove them). People can mute others.
    // v7: instant groups live in the same table, flagged, and expire after INSTANT_TTL_MS of quiet.
    const gcols = this.sql.exec<{ name: string }>('PRAGMA table_info(groups)').toArray().map((c) => c.name);
    if (!gcols.includes('instant')) {
      this.sql.exec('ALTER TABLE groups ADD COLUMN instant INTEGER NOT NULL DEFAULT 0');
      this.sql.exec('ALTER TABLE groups ADD COLUMN last_used INTEGER');
    }
    const gmcols = this.sql.exec<{ name: string }>('PRAGMA table_info(group_members)').toArray().map((c) => c.name);
    if (!gmcols.includes('added_by')) this.sql.exec('ALTER TABLE group_members ADD COLUMN added_by TEXT');
    // One-time sign-in links: move your sign-in from Safari into the Home Screen app (separate storage on iPhone).
    this.sql.exec('CREATE TABLE IF NOT EXISTS signin_codes (code TEXT PRIMARY KEY, member_id TEXT NOT NULL, expires INTEGER NOT NULL)');
    // The device each person last talked on: teammates' voices play only there (see setActive).
    this.sql.exec('CREATE TABLE IF NOT EXISTS active_devices (member_id TEXT PRIMARY KEY, pid TEXT NOT NULL)');
    this.sql.exec(`CREATE TABLE IF NOT EXISTS mutes (
      muter TEXT NOT NULL, muted TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (muter, muted))`);
    if (!this.sql.exec('SELECT 1 FROM meta WHERE key = ?', 'links-v6').toArray().length) {
      // Who added whom so far: the group's creator, or whoever invited them in through a link.
      this.sql.exec(`UPDATE group_members SET added_by = (SELECT owner FROM groups g WHERE g.id = group_members.group_id)
        WHERE added_by IS NULL AND member_id != COALESCE((SELECT owner FROM groups g WHERE g.id = group_members.group_id), '')`);
      this.sql.exec(`UPDATE group_members SET added_by = (
          SELECT j.invited_by FROM join_requests j WHERE j.member_id = group_members.member_id AND j.invite_group = group_members.group_id
            AND j.status = 'approved' AND j.invited_by IS NOT NULL LIMIT 1)
        WHERE EXISTS (
          SELECT 1 FROM join_requests j WHERE j.member_id = group_members.member_id AND j.invite_group = group_members.group_id
            AND j.status = 'approved' AND j.invited_by IS NOT NULL)`);
      // Old single-use links: spent or expired ones go; open ones keep working, now without an end date.
      this.sql.exec('DELETE FROM invites WHERE used_by IS NOT NULL OR expires < ?', Date.now());
      this.sql.exec('UPDATE invites SET expires = 0');
      this.sql.exec('INSERT INTO meta (key, value) VALUES (?, ?)', 'links-v6', String(Date.now()));
    }
    // DND is a Premium feature for now: nobody can be on it (also undoes it for anyone who was).
    if (!DND_ENABLED) this.sql.exec("UPDATE members SET status = 'available' WHERE status = 'dnd'");
    // Heartbeats are answered by the runtime without waking the object.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // ---------------------------------------------------------------- HTTP

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/api/join' && req.method === 'POST') return this.join(req);
    if (url.pathname === '/api/join/status' && req.method === 'GET') return this.joinStatus(req);
    if (url.pathname === '/api/invite' && req.method === 'GET') {
      // Public: lets the join screen say "Alex invited you to Design" (or explain why a link doesn't work).
      const inv = this.openInvite(url.searchParams.get('code') || '');
      if ('error' in inv) return json({ error: inv.error }, 404);
      return json({ group: inv.group.name, by: inv.by?.name ?? 'A teammate' });
    }
    if (url.pathname === '/api/ws') return this.openSocket(req, url);
    if (url.pathname === '/api/signin' && req.method === 'POST') return this.signin(req);

    const mid = await verifyToken(this.env, bearer(req));
    const me = mid ? this.member(mid) : null;
    if (url.pathname === '/api/me') {
      if (!me) return json({ error: 'Not signed in' }, 401);
      if (req.method === 'GET') return json({ member: me });
      if (req.method === 'DELETE') {
        // "Leave team": remove the member everywhere and disconnect their devices.
        this.removeMember(me.id);
        return json({ ok: true });
      }
    }
    if (url.pathname === '/api/state' && req.method === 'GET') {
      if (!me) return json({ error: 'Not signed in' }, 401);
      return json(this.stateFor(me.id));
    }
    if (url.pathname === '/api/action' && req.method === 'POST') {
      if (!me) return json({ error: 'Your session expired. Please join again.' }, 401);
      let action: Action;
      try {
        action = await req.json();
      } catch {
        return json({ error: 'Bad request' }, 400);
      }
      try {
        const result = await this.act(me, action, req.headers.get('CF-Connecting-IP') || 'local');
        this.broadcastState();
        return json({ ok: true, ...result });
      } catch (e) {
        if (e instanceof ActionError) return json({ error: e.message }, 400);
        throw e;
      }
    }
    return json({ error: 'Not found' }, 404);
  }

  private tooManyFailures(ip: string): boolean {
    const f = this.failures.get(ip);
    return Boolean(f && f.n >= 8 && f.until > Date.now());
  }

  private recordFailure(ip: string): void {
    const f = this.failures.get(ip);
    const cur = f && f.until > Date.now() ? f : { n: 0, until: 0 };
    this.failures.set(ip, { n: cur.n + 1, until: Date.now() + 15 * 60_000 });
  }

  private async join(req: Request): Promise<Response> {
    const ip = req.headers.get('CF-Connecting-IP') || 'local';
    if (this.tooManyFailures(ip)) return json({ error: 'Too many wrong attempts. Wait 15 minutes and try again.' }, 429);
    let body: { name?: unknown; color?: unknown; photo?: unknown; invite?: unknown; adminCode?: unknown; existing?: unknown };
    try {
      body = await req.json();
    } catch {
      return json({ error: 'Bad request' }, 400);
    }
    // There is no team passcode: people join with a teammate's invite link. The admin code (a secret) starts a
    // brand-new team, or lets an admin get back in on a new device.
    let invite: { code: string; group: Group; by: Member | null } | null = null;
    let adminCode = false;
    if (typeof body.invite === 'string' && body.invite) {
      const inv = this.openInvite(body.invite);
      if ('error' in inv) {
        this.recordFailure(ip);
        return json({ error: inv.error }, 401);
      }
      invite = inv;
    } else if (typeof body.adminCode === 'string' && body.adminCode) {
      if (!this.env.ADMIN_CODE || !(await safeEqual(body.adminCode.trim(), this.env.ADMIN_CODE.trim()))) {
        this.recordFailure(ip);
        return json({ error: 'That admin code is not right.' }, 401);
      }
      adminCode = true;
    } else {
      return json({ error: 'You need an invite link to join. Ask a teammate to send you one.' }, 401);
    }
    this.failures.delete(ip);

    const name = typeof body.name === 'string' ? body.name.trim().replace(/\s+/g, ' ').slice(0, 24) : '';
    if (!name) return json({ error: 'Please enter your name.' }, 400);
    const color = typeof body.color === 'string' && COLOR_RE.test(body.color) ? body.color : '#ea580c';
    let photo: string | null = null;
    if (typeof body.photo === 'string' && body.photo) {
      if (!/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(body.photo) || body.photo.length > MAX_PHOTO_CHARS) {
        return json({ error: 'That photo is too large. Try a smaller one.' }, 400);
      }
      photo = body.photo;
    }
    const key = name.toLowerCase();
    const now = Date.now();
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM members').one().n;
    const existing = this.sql.exec<{ id: string; admin: number }>('SELECT id, admin FROM members WHERE name_key = ?', key).toArray()[0];

    if (adminCode) {
      if (existing) {
        // An admin back on a new device. (The code can't be used to sign in as someone who isn't an admin.)
        if (!existing.admin) return json({ error: `${name} is already on the team and isn't an admin. Pick another name.` }, 409);
        return json({ token: await issueToken(this.env, existing.id), member: this.member(existing.id) });
      }
      const id = this.insertMember(name, color, photo, true);
      // A brand-new team starts with one group, so there is somewhere to invite people to.
      if (count === 0) {
        const gid = randomId();
        this.sql.exec('INSERT INTO groups (id, name, owner, created) VALUES (?, ?, ?, ?)', gid, 'Team', id, now);
        this.sql.exec('INSERT INTO group_members (group_id, member_id) VALUES (?, ?)', gid, id);
      }
      this.broadcastState();
      return json({ token: await issueToken(this.env, id), member: this.member(id) });
    }

    if (!existing) {
      // A new person with a link: straight in, into the link's group.
      if (count >= MAX_MEMBERS) return json({ error: 'This team is full.' }, 429);
      const id = this.insertMember(name, color, photo, false);
      this.sql.exec('INSERT OR IGNORE INTO group_members (group_id, member_id, added_by) VALUES (?, ?, ?)', invite!.group.id, id, invite!.by?.id ?? null);
      this.broadcastState();
      return json({ token: await issueToken(this.env, id), member: this.member(id) });
    }

    // The name is taken. Either a different person (pick another name), or the same teammate on a new device,
    // which an admin has to confirm (a link alone must not let anyone sign in as someone else).
    if (body.existing !== true) return json({ error: `Someone called ${name} is already on the team.`, nameTaken: true }, 409);
    this.sql.exec('DELETE FROM join_requests WHERE created < ?', now - 7 * 24 * 3600_000);
    this.sql.exec("DELETE FROM join_requests WHERE name_key = ? AND status = 'pending'", key);
    const pending = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM join_requests WHERE status = 'pending'").one().n;
    if (pending >= MAX_PENDING) return json({ error: 'Too many people are waiting to join. Ask an admin to review the requests.' }, 429);
    const rid = randomId();
    this.sql.exec(
      'INSERT INTO join_requests (id, name, name_key, color, photo, created, invite_group, invited_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      rid, name, key, color, photo, now, invite!.group.id, invite!.by?.id ?? null,
    );
    this.broadcastState();
    this.notifyAdmins(name);
    return json({ pending: true, requestToken: await issueToken(this.env, REQ_PREFIX + rid) });
  }

  private insertMember(name: string, color: string, photo: string | null, admin: boolean): string {
    const id = randomId();
    const now = Date.now();
    this.sql.exec(
      'INSERT INTO members (id, name, name_key, color, photo, status, created, last_seen, admin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      id, name, name.toLowerCase(), color, photo, 'available', now, now, admin ? 1 : 0,
    );
    return id;
  }

  /** Redeem a one-time sign-in link (made on a device that is already signed in). */
  private async signin(req: Request): Promise<Response> {
    const ip = req.headers.get('CF-Connecting-IP') || 'local';
    if (this.tooManyFailures(ip)) return json({ error: 'Too many wrong attempts. Wait 15 minutes and try again.' }, 429);
    let code = '';
    try {
      code = String(((await req.json()) as { code?: unknown }).code ?? '');
    } catch {
      return json({ error: 'Bad request' }, 400);
    }
    this.sql.exec('DELETE FROM signin_codes WHERE expires < ?', Date.now());
    const row = /^[A-Za-z0-9_-]{8,40}$/.test(code)
      ? this.sql.exec<{ member_id: string }>('SELECT member_id FROM signin_codes WHERE code = ?', code).toArray()[0]
      : undefined;
    const member = row ? this.member(row.member_id) : null;
    if (!member) {
      this.recordFailure(ip);
      return json({ error: 'This sign-in link has expired or was already used. Make a new one on your other device.' }, 401);
    }
    this.sql.exec('DELETE FROM signin_codes WHERE code = ?', code); // single use
    return json({ token: await issueToken(this.env, member.id), member });
  }

  /** Polled by a device that is waiting for approval. */
  private async joinStatus(req: Request): Promise<Response> {
    const subject = await verifyToken(this.env, bearer(req));
    if (!subject?.startsWith(REQ_PREFIX)) return json({ status: 'declined' });
    const r = this.sql
      .exec<{ status: string; member_id: string | null }>('SELECT status, member_id FROM join_requests WHERE id = ?', subject.slice(REQ_PREFIX.length))
      .toArray()[0];
    if (!r || r.status === 'declined') return json({ status: 'declined' });
    if (r.status === 'pending') return json({ status: 'pending' });
    const member = r.member_id ? this.member(r.member_id) : null;
    if (!member) return json({ status: 'declined' });
    return json({ status: 'approved', token: await issueToken(this.env, member.id), member });
  }

  private async openSocket(req: Request, url: URL): Promise<Response> {
    if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Expected WebSocket' }, 426);
    // Token travels in Sec-WebSocket-Protocol ("talky, <token>") so it never appears in a URL or log.
    const protocols = (req.headers.get('Sec-WebSocket-Protocol') || '').split(',').map((s) => s.trim());
    const token = protocols.find((p) => p !== WS_PROTOCOL);
    const mid = await verifyToken(this.env, token);
    const member = mid ? this.member(mid) : null;
    const pid = url.searchParams.get('pid') || '';

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const headers = protocols.includes(WS_PROTOCOL) ? { 'Sec-WebSocket-Protocol': WS_PROTOCOL } : undefined;

    if (!member || !PID_RE.test(pid)) {
      // Accept just to send a clear close code the client can act on.
      this.ctx.acceptWebSocket(server, ['rejected']);
      server.close(CLOSE_AUTH, 'Session expired. Please join again.');
      return new Response(null, { status: 101, webSocket: client, headers });
    }

    // The same app instance reconnecting: retire its old socket quietly.
    for (const old of this.ctx.getWebSockets(`p:${pid}`)) {
      try { old.close(CLOSE_REPLACED, 'Replaced by a newer connection'); } catch {}
    }

    this.ctx.acceptWebSocket(server, [`m:${member.id}`, `p:${pid}`]);
    const att: Attachment = { mid: member.id, pid, hidden: false, since: Date.now(), lastMsg: Date.now() };
    server.serializeAttachment(att);
    this.sql.exec('UPDATE members SET last_seen = ? WHERE id = ?', Date.now(), member.id);

    this.pruneInstant();
    const peers = this.livePeers().filter((p) => p.pid !== pid && p.mid !== member.id);
    const welcomeState = this.stateFor(member.id);
    this.send(server, {
      t: 'welcome',
      you: { mid: member.id, pid },
      state: welcomeState,
      members: welcomeState.members, // clients from before groups read this until they update
      peers,
      ice: await iceServers(this.env),
      turn: turnConfigured(this.env),
      vapid: pushConfigured(this.env) ? this.env.VAPID_PUBLIC_KEY! : null,
      active: this.activeMap(),
      now: Date.now(),
    });
    this.broadcast({ t: 'peer-join', peer: { pid, mid: member.id } }, (a) => a.pid !== pid && a.mid !== member.id);
    await this.ensureAlarm();
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  // ---------------------------------------------------------------- admin & group actions

  private async act(me: Member, a: Action, ip: string): Promise<Record<string, unknown> | void> {
    const requireAdmin = () => {
      if (!me.admin) throw new ActionError('Only an admin can do that.');
    };
    switch (a.type) {
      case 'claim-admin': {
        if (this.tooManyFailures(ip)) throw new ActionError('Too many wrong attempts. Wait 15 minutes and try again.');
        if (!this.env.ADMIN_CODE || typeof a.code !== 'string' || !(await safeEqual(a.code.trim(), this.env.ADMIN_CODE.trim()))) {
          this.recordFailure(ip);
          throw new ActionError('That admin code is not right.');
        }
        this.sql.exec('UPDATE members SET admin = 1 WHERE id = ?', me.id);
        return;
      }
      case 'approve': {
        requireAdmin();
        const r = this.request(a.request);
        if (!r) throw new ActionError('That request is no longer waiting.');
        // A request for an existing name signs the new device in as that teammate; otherwise create them.
        let id = this.sql.exec<{ id: string }>('SELECT id FROM members WHERE name_key = ?', r.name.toLowerCase()).toArray()[0]?.id;
        if (!id) {
          id = this.insertMember(r.name, r.color, r.photo, false);
          // A new person joins the chosen groups (default: the team's first group) so they can talk to someone.
          const all = this.groups();
          const invited = r.inviteGroup ? all.filter((g) => g.id === r.inviteGroup) : [];
          const chosen = Array.isArray(a.groups) ? all.filter((g) => a.groups!.includes(g.id)) : invited.length ? invited : all.slice(0, 1);
          for (const g of chosen) this.sql.exec('INSERT OR IGNORE INTO group_members (group_id, member_id, added_by) VALUES (?, ?, ?)', g.id, id, me.id);
        }
        this.sql.exec("UPDATE join_requests SET status = 'approved', member_id = ? WHERE id = ?", id, r.id);
        return;
      }
      case 'decline': {
        requireAdmin();
        this.sql.exec("UPDATE join_requests SET status = 'declined' WHERE id = ? AND status = 'pending'", a.request);
        return;
      }
      case 'remove-member': {
        requireAdmin();
        const target = this.member(a.member);
        if (!target) throw new ActionError('That person is not on the team.');
        if (target.admin && this.adminCount() === 1) throw new ActionError('Make someone else an admin first.');
        this.removeMember(target.id);
        return;
      }
      case 'set-admin': {
        requireAdmin();
        const target = this.member(a.member);
        if (!target) throw new ActionError('That person is not on the team.');
        if (!a.admin && target.admin && this.adminCount() === 1) throw new ActionError('The team needs at least one admin.');
        this.sql.exec('UPDATE members SET admin = ? WHERE id = ?', a.admin ? 1 : 0, target.id);
        return;
      }
      case 'group-save': {
        const name = typeof a.name === 'string' ? a.name.trim().replace(/\s+/g, ' ').slice(0, 30) : '';
        if (!name) throw new ActionError('Give the group a name.');
        const valid = this.visibleIds(me.id);
        const members = [...new Set(Array.isArray(a.members) ? a.members : [])].filter((id) => typeof id === 'string' && valid.has(id));
        let id = a.id;
        if (id) {
          const g = this.group(id);
          if (!g) throw new ActionError('That group no longer exists.');
          if (g.instant) throw new ActionError('Save this instant group first, then you can edit it.');
          if (!g.members.includes(me.id) && !me.admin) throw new ActionError('Only members of this group can add people to it.');
          if (name !== g.name && !this.canManage(me, g)) throw new ActionError('Only the group creator or an admin can rename it.');
          // Anyone in the group may add people; only an admin or whoever added someone may take them out.
          const removed = g.members.filter((m) => !members.includes(m) && valid.has(m) && m !== me.id);
          const blocked = removed.filter((m) => !this.canRemove(me, g, m));
          if (blocked.length) throw new ActionError(`Only an admin or the person who added ${this.member(blocked[0])?.name ?? 'them'} can remove them.`);
          this.sql.exec('UPDATE groups SET name = ? WHERE id = ?', name, id);
          for (const m of removed) this.sql.exec('DELETE FROM group_members WHERE group_id = ? AND member_id = ?', id, m);
        } else {
          if (!members.includes(me.id)) members.push(me.id); // the creator is in their own group
          if (members.length < 2) throw new ActionError('Pick at least one teammate.');
          const n = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM groups WHERE instant = 0').one().n;
          if (n >= MAX_GROUPS) throw new ActionError('This team already has the maximum number of groups.');
          id = randomId();
          this.sql.exec('INSERT INTO groups (id, name, owner, created) VALUES (?, ?, ?, ?)', id, name, me.id, Date.now());
        }
        for (const m of members)
          this.sql.exec('INSERT OR IGNORE INTO group_members (group_id, member_id, added_by) VALUES (?, ?, ?)', id, m, m === me.id ? null : me.id);
        this.pruneGroups();
        return { id };
      }
      case 'group-keep': {
        // "Save as group": an instant group becomes an ordinary, lasting group (named by whoever saves it).
        const g = this.group(a.id);
        if (!g || !g.instant) throw new ActionError('That instant group has already gone.');
        if (!g.members.includes(me.id)) throw new ActionError('Only people in it can save it.');
        const name = typeof a.name === 'string' ? a.name.trim().replace(/\s+/g, ' ').slice(0, 30) : '';
        if (!name) throw new ActionError('Give the group a name.');
        const n = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM groups WHERE instant = 0').one().n;
        if (n >= MAX_GROUPS) throw new ActionError('This team already has the maximum number of groups.');
        this.sql.exec('UPDATE groups SET instant = 0, name = ?, owner = ?, last_used = NULL WHERE id = ?', name, me.id, g.id);
        return { id: g.id };
      }
      case 'group-remove': {
        const g = this.group(a.group);
        if (!g || !g.members.includes(a.member)) return;
        if (!this.canRemove(me, g, a.member)) throw new ActionError(`Only an admin or the person who added ${this.member(a.member)?.name ?? 'them'} can remove them.`);
        this.sql.exec('DELETE FROM group_members WHERE group_id = ? AND member_id = ?', g.id, a.member);
        this.pruneGroups();
        return;
      }
      case 'mute': {
        const target = this.member(a.member);
        if (!target || target.id === me.id || !this.visibleIds(me.id).has(target.id)) throw new ActionError('You can only mute people in your groups.');
        if (a.on) this.sql.exec('INSERT OR IGNORE INTO mutes (muter, muted, created) VALUES (?, ?, ?)', me.id, target.id, Date.now());
        else this.sql.exec('DELETE FROM mutes WHERE muter = ? AND muted = ?', me.id, target.id);
        return;
      }
      case 'group-delete': {
        const g = this.group(a.id);
        if (!g) return;
        if (!this.canManage(me, g)) throw new ActionError('Only the group creator or an admin can delete it.');
        this.deleteGroup(g.id);
        return;
      }
      case 'group-leave': {
        this.sql.exec('DELETE FROM group_members WHERE group_id = ? AND member_id = ?', a.id, me.id);
        this.sql.exec('DELETE FROM invites WHERE group_id = ? AND created_by = ?', a.id, me.id);
        this.pruneGroups();
        return;
      }
      case 'invite-create': {
        // Each member has one reusable link per group. Asking again returns the same link.
        const g = this.group(a.group);
        if (!g) throw new ActionError('That group no longer exists.');
        if (g.instant) throw new ActionError('Save this instant group as a group to invite people to it.');
        if (!g.members.includes(me.id) && !me.admin) throw new ActionError('Only members of this group can invite people to it.');
        const have = this.sql.exec<{ code: string }>('SELECT code FROM invites WHERE group_id = ? AND created_by = ? ORDER BY created DESC LIMIT 1', g.id, me.id).toArray()[0];
        if (have) return { code: have.code };
        return { code: this.newInvite(g.id, me.id) };
      }
      case 'signin-link': {
        // A one-time link (30 minutes) that signs this same person in on another device / the Home Screen app.
        const code = randomId(12);
        this.sql.exec('DELETE FROM signin_codes WHERE member_id = ? OR expires < ?', me.id, Date.now());
        this.sql.exec('INSERT INTO signin_codes (code, member_id, expires) VALUES (?, ?, ?)', code, me.id, Date.now() + 30 * 60_000);
        return { code };
      }
      case 'invite-accept': {
        // Someone already on the team opened a group's link: they join that group.
        const inv = this.openInvite(typeof a.code === 'string' ? a.code : '');
        if ('error' in inv) throw new ActionError(inv.error);
        this.sql.exec('INSERT OR IGNORE INTO group_members (group_id, member_id, added_by) VALUES (?, ?, ?)', inv.group.id, me.id, inv.by?.id ?? null);
        return { id: inv.group.id, name: inv.group.name };
      }
      case 'invite-reset': {
        // The old link stops working. Your own link is replaced right away; an admin can also switch off someone else's.
        const g = this.group(a.group);
        if (!g) throw new ActionError('That group no longer exists.');
        const by = a.by ?? me.id;
        if (by !== me.id && !me.admin) throw new ActionError("Only an admin can reset someone else's link.");
        this.sql.exec('DELETE FROM invites WHERE group_id = ? AND created_by = ?', g.id, by);
        if (by === me.id && (g.members.includes(me.id) || me.admin)) return { code: this.newInvite(g.id, me.id) };
        return;
      }
      case 'invite-revoke': {
        const inv = this.sql.exec<{ created_by: string }>('SELECT created_by FROM invites WHERE code = ?', a.code).toArray()[0];
        if (!inv) return;
        if (inv.created_by !== me.id && !me.admin) throw new ActionError('Only the person who made the link or an admin can cancel it.');
        this.sql.exec('DELETE FROM invites WHERE code = ?', a.code);
        return;
      }
      case 'push-subscribe': {
        if (!this.savePushSub(me.id, a.sub)) throw new ActionError('That notification subscription is not valid.');
        return;
      }
      case 'nudge': {
        // "Come online" for someone offline, or "please turn off Do not disturb" for someone who is on DND.
        const target = this.member(a.member);
        if (!target || target.id === me.id || !this.visibleIds(me.id).has(target.id)) throw new ActionError('You can only nudge people in your groups.');
        if (this.hasMuted(target.id, me.id)) throw new ActionError(`${target.name} muted you.`);
        const sockets = this.ctx.getWebSockets(`m:${target.id}`).filter((ws) => ws.deserializeAttachment());
        const subs = pushConfigured(this.env)
          ? this.sql.exec<{ endpoint: string; sub: string }>('SELECT endpoint, sub FROM push_subs WHERE member_id = ?', target.id).toArray()
          : [];
        if (!sockets.length && !subs.length) throw new ActionError(`${target.name} hasn't turned on notifications, so they can't be nudged.`);
        const key = `nudge:${me.id}>${target.id}`;
        const last = this.lastPush.get(key) || 0;
        if (Date.now() - last < NUDGE_THROTTLE_MS) {
          throw new ActionError(`You nudged ${target.name} a moment ago. Try again in ${Math.ceil((NUDGE_THROTTLE_MS - (Date.now() - last)) / 1000)} s.`);
        }
        this.lastPush.set(key, Date.now());
        // In the app, if it's open…
        for (const ws of sockets) this.send(ws, { t: 'nudge', from: me.id });
        // …and as a notification, for when it's closed or in the background.
        const dnd = target.status === 'dnd';
        if (subs.length)
          this.push(subs, {
            title: dnd ? `${me.name} wants to talk to you` : 'Come to Talky! 🔔',
            body: dnd ? "You're on Do not disturb. Open Talky to turn DND off." : `${me.name} is asking you to come online.`,
            tag: `nudge-${me.id}`,
            url: '/',
          });
        return { sent: sockets.length + subs.length };
      }
      default:
        throw new ActionError('Unknown action.');
    }
  }

  private savePushSub(mid: string, raw: PushSubJSON): boolean {
    if (!raw || typeof raw.endpoint !== 'string' || !raw.endpoint.startsWith('https://') || !raw.keys?.p256dh || !raw.keys?.auth) return false;
    const sub: PushSubJSON = { endpoint: raw.endpoint, keys: { p256dh: raw.keys.p256dh, auth: raw.keys.auth } };
    this.sql.exec('INSERT OR REPLACE INTO push_subs (endpoint, member_id, sub, created) VALUES (?, ?, ?, ?)', sub.endpoint, mid, JSON.stringify(sub), Date.now());
    return true;
  }

  private canManage(me: Member, g: Group): boolean {
    return me.admin || (g.owner === me.id && g.members.includes(me.id));
  }

  /** Taking someone out of a group: an admin, or whoever added them to it. */
  private canRemove(me: Member, g: Group, mid: string): boolean {
    return me.admin || (g.added[mid] === me.id && g.members.includes(me.id));
  }

  private newInvite(gid: string, by: string): string {
    const code = randomId(12);
    this.sql.exec('INSERT INTO invites (code, group_id, created_by, created, expires) VALUES (?, ?, ?, ?, 0)', code, gid, by, Date.now());
    return code;
  }

  private hasMuted(muter: string, muted: string): boolean {
    return this.sql.exec('SELECT 1 FROM mutes WHERE muter = ? AND muted = ?', muter, muted).toArray().length > 0;
  }

  /** Who a member may see: themselves and everyone sharing a group with them. Admins see the whole team. */
  private visibleIds(mid: string, cache?: { members: Member[]; groups: Group[] }): Set<string> {
    const members = cache?.members ?? this.members();
    if (members.find((m) => m.id === mid)?.admin) return new Set(members.map((m) => m.id));
    const ids = new Set([mid]);
    for (const g of cache?.groups ?? this.groups()) if (g.members.includes(mid)) g.members.forEach((id) => ids.add(id));
    return ids;
  }

  private removeMember(id: string): void {
    this.sql.exec('DELETE FROM push_subs WHERE member_id = ?', id);
    this.sql.exec('DELETE FROM group_members WHERE member_id = ?', id);
    this.sql.exec('UPDATE group_members SET added_by = NULL WHERE added_by = ?', id);
    this.sql.exec('DELETE FROM invites WHERE created_by = ?', id);
    this.sql.exec('DELETE FROM signin_codes WHERE member_id = ?', id);
    this.sql.exec('DELETE FROM mutes WHERE muter = ? OR muted = ?', id, id);
    this.sql.exec('UPDATE groups SET owner = NULL WHERE owner = ?', id);
    this.sql.exec('DELETE FROM members WHERE id = ?', id);
    this.pruneGroups();
    for (const ws of this.ctx.getWebSockets(`m:${id}`)) {
      this.leave(ws);
      try { ws.close(CLOSE_AUTH, 'Removed from team'); } catch {}
    }
    this.broadcastState();
  }

  /** A group with fewer than two people left has no purpose. */
  private pruneGroups(): void {
    const empty = this.sql
      .exec<{ id: string }>('SELECT g.id FROM groups g LEFT JOIN group_members gm ON gm.group_id = g.id GROUP BY g.id HAVING COUNT(gm.member_id) < 2')
      .toArray();
    for (const g of empty) this.deleteGroup(g.id);
  }

  private deleteGroup(id: string): void {
    this.sql.exec('DELETE FROM invites WHERE group_id = ?', id);
    this.sql.exec('DELETE FROM group_members WHERE group_id = ?', id);
    this.sql.exec('DELETE FROM groups WHERE id = ?', id);
  }

  private adminCount(): number {
    return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM members WHERE admin = 1').one().n;
  }

  // ---------------------------------------------------------------- WebSocket events (hibernation API)

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > 64_000) return;
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;
    att.lastMsg = Date.now();
    let msg: ClientMsg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }

    switch (msg.t) {
      case 'signal': {
        // Relay only between different members' live app instances.
        for (const target of this.ctx.getWebSockets(`p:${msg.to}`)) {
          const ta = target.deserializeAttachment() as Attachment | null;
          if (ta && ta.mid !== att.mid) this.send(target, { t: 'signal', from: att.pid, d: msg.d });
        }
        break;
      }
      case 'talk': {
        this.relayTalk(ws, att, msg.on, msg.to, msg.fx);
        break;
      }
      case 'fun': {
        this.relayFun(att, msg.to, msg.kind, msg.v, Boolean(msg.big));
        break;
      }
      case 'status': {
        const status: Availability = msg.status === 'dnd' && DND_ENABLED ? 'dnd' : 'available';
        this.sql.exec('UPDATE members SET status = ? WHERE id = ?', status, att.mid);
        this.broadcastState();
        break;
      }
      case 'visibility': {
        const hidden = Boolean(msg.hidden);
        if (att.hidden !== hidden) {
          att.hidden = hidden;
          // Teammates see "Away" (and can nudge) when every device of a person has Talky in the background.
          this.broadcast({ t: 'peer-hidden', pid: att.pid, hidden }, (a) => a.mid !== att.mid);
        }
        break;
      }
      case 'active': {
        // "Play here": this device takes over playing teammates' voices from the person's other devices.
        this.setActive(att.mid, att.pid);
        break;
      }
      case 'client': {
        // Sticky: once someone has used the installed app, admins see it as installed.
        if (msg.standalone) {
          const was = this.sql.exec<{ installed: number }>('SELECT installed FROM members WHERE id = ?', att.mid).toArray()[0]?.installed;
          if (was === 0) {
            this.sql.exec('UPDATE members SET installed = 1 WHERE id = ?', att.mid);
            this.broadcastState();
          }
        }
        break;
      }
      case 'push-sub': {
        if (msg.sub) {
          this.savePushSub(att.mid, msg.sub);
        } else if (msg.endpoint) {
          this.sql.exec('DELETE FROM push_subs WHERE endpoint = ? AND member_id = ?', msg.endpoint, att.mid);
        }
        this.broadcastState();
        break;
      }
    }
    ws.serializeAttachment(att);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch {}
    this.leave(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.leave(ws);
  }

  /** Heartbeat sweep: drop sockets whose client stopped pinging (phone slept, network vanished). */
  async alarm(): Promise<void> {
    const now = Date.now();
    if (this.pruneInstant()) this.broadcastState();
    for (const ws of this.ctx.getWebSockets()) {
      const att = ws.deserializeAttachment() as Attachment | null;
      if (!att) continue;
      const pinged = this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0;
      const last = Math.max(pinged, att.lastMsg, att.since);
      if (now - last > STALE_AFTER_MS) {
        try { ws.close(1001, 'Heartbeat timeout'); } catch {}
        this.leave(ws);
      }
    }
    await this.ensureAlarm();
  }

  // ---------------------------------------------------------------- talking

  private relayTalk(ws: WebSocket, att: Attachment, on: boolean, to: string, fx?: string): void {
    const effect = fx && fx !== 'normal' && VOICE_FX.some((v) => v.id === fx) ? fx : undefined;
    const sender = this.member(att.mid);
    if (!sender) return;
    const members = this.members();
    // Talking always happens inside a group: the whole group ('g:<id>'), some of its members
    // ('g:<id>:<mid>,<mid>'), or one person you share a group with (a member id).
    let targets: Member[];
    let group: Group | null = null;
    let direct = false;
    let created = false;
    if (to.startsWith('p:')) {
      // Several people picked on the talk screen: their instant group (made now if it doesn't exist yet).
      if (!on) {
        // Stopping: find it, but never create one.
        const set = new Set([...to.slice(2).split(','), att.mid]);
        group = this.groups().find((g) => g.instant && g.members.length === set.size && g.members.every((m) => set.has(m))) ?? null;
        if (!group) return;
      } else {
        this.pruneInstant();
        const before = this.groups().length;
        group = this.instantFor(sender, [...new Set(to.slice(2).split(',').filter((x) => x && x !== att.mid))]);
        if (!group) return;
        created = this.groups().length !== before;
      }
      targets = members.filter((m) => group!.members.includes(m.id) && m.id !== att.mid);
    } else if (to.startsWith('g:')) {
      const [gid, list] = to.slice(2).split(':');
      group = this.group(gid);
      if (!group || !group.members.includes(att.mid)) return;
      const pick = list ? new Set(list.split(',')) : null;
      direct = Boolean(pick);
      targets = members.filter((m) => group!.members.includes(m.id) && m.id !== att.mid && (!pick || pick.has(m.id)));
    } else {
      const shared = this.groups().some((g) => g.members.includes(att.mid) && g.members.includes(to));
      if (!shared) return;
      direct = true;
      targets = members.filter((m) => m.id === to && m.id !== att.mid);
    }
    // Talking on a device makes it your active one: from now on, voices for you play on it (not your other devices).
    if (on) this.setActive(att.mid, att.pid);
    // An instant group stays alive while people use it; a new one is shown to its members before the voice arrives.
    if (on && group?.instant) this.sql.exec('UPDATE groups SET last_used = ? WHERE id = ?', Date.now(), group.id);
    if (created) this.broadcastState();
    const denied: string[] = [];
    const notified: string[] = [];
    const online = new Map<string, Attachment[]>();
    for (const s of this.ctx.getWebSockets()) {
      const a = s.deserializeAttachment() as Attachment | null;
      if (a) online.set(a.mid, [...(online.get(a.mid) || []), a]);
    }

    const mutedMe = new Set(this.sql.exec<{ muter: string }>('SELECT muter FROM mutes WHERE muted = ?', att.mid).toArray().map((r) => r.muter));
    for (const m of targets) {
      if (mutedMe.has(m.id)) continue; // they don't hear me (and I was told)
      if (m.status === 'dnd') {
        denied.push(m.id);
        continue;
      }
      // Only their active device rings and plays (if it's online); "stopped talking" goes to all, to be safe.
      const active = this.activePid(m.id);
      for (const s of this.ctx.getWebSockets(`m:${m.id}`)) {
        const a = s.deserializeAttachment() as Attachment | null;
        if (on && active && a?.pid !== active) continue;
        this.send(s, { t: 'talk', on, from: att.mid, fromPid: att.pid, to: direct ? 'you' : 'group', group: group?.id, fx: on ? effect : undefined });
      }
      // Talking to one person whose app isn't open: send them a notification instead.
      // (Not for group talk: offline members shouldn't get pinged every time the others chat.)
      const sessions = online.get(m.id) || [];
      // (An instant group is a pick of people, so its offline members are notified too.)
      if (on && ((direct && targets.length === 1) || group?.instant) && sessions.every((a) => a.hidden) && this.maybeNotify(sender, m, null))
        notified.push(m.id);
    }
    if (on) this.send(ws, { t: 'talk-result', to, denied, notified });
  }

  /** Per sender: when they last sent a sound, and their recent emoji (anti-spam; resets if the object sleeps). */
  private funLog = new Map<string, { sound: number; emoji: number[] }>();

  /** An emoji or a fun sound: to the same people a talk to `to` would reach, except anyone who muted the sender.
   *  Unlike talking it never creates an instant group, and people on Do not disturb still get it (their app keeps it quiet). */
  private relayFun(att: Attachment, to: string, kind: string, v: string, big: boolean): void {
    if (kind === 'emoji' ? !FUN_EMOJI.includes(v) : kind === 'sound' ? !FUN_SOUNDS.some((x) => x.id === v) : true) return;
    const now = Date.now();
    const log = this.funLog.get(att.mid) ?? { sound: 0, emoji: [] };
    if (kind === 'sound') {
      if (now - log.sound < FUN_SOUND_GAP_MS - 300) return; // (a little slack for clock jitter)
      log.sound = now;
    } else {
      log.emoji = log.emoji.filter((t) => now - t < FUN_EMOJI_WINDOW_MS);
      if (log.emoji.length >= FUN_EMOJI_MAX) return;
      log.emoji.push(now);
    }
    this.funLog.set(att.mid, log);

    const shares = (mid: string) => this.groups().some((g) => g.members.includes(att.mid) && g.members.includes(mid));
    let group: Group | null = null;
    let ids: string[];
    if (to.startsWith('p:')) {
      ids = [...new Set(to.slice(2).split(','))].filter((m) => m && m !== att.mid && shares(m));
      const set = new Set([...ids, att.mid]);
      group = this.groups().find((g) => g.instant && g.members.length === set.size && g.members.every((m) => set.has(m))) ?? null;
    } else if (to.startsWith('g:')) {
      group = this.group(to.slice(2).split(':')[0]);
      if (!group || !group.members.includes(att.mid)) return;
      ids = group.members.filter((m) => m !== att.mid);
    } else {
      if (to === att.mid || !shares(to)) return;
      ids = [to];
    }
    const mutedMe = new Set(this.sql.exec<{ muter: string }>('SELECT muter FROM mutes WHERE muted = ?', att.mid).toArray().map((r) => r.muter));
    const msg: ServerMsg = { t: 'fun', from: att.mid, kind: kind as 'emoji' | 'sound', v, big: big || undefined, to: group ? 'group' : 'you', group: group?.id };
    for (const mid of ids) {
      if (mutedMe.has(mid)) continue;
      for (const s of this.ctx.getWebSockets(`m:${mid}`)) this.send(s, msg);
    }
  }

  private lastPush = new Map<string, number>();

  private maybeNotify(from: Member, to: Member, where: string | null): boolean {
    if (!pushConfigured(this.env)) return false;
    const subs = this.sql.exec<{ endpoint: string; sub: string }>('SELECT endpoint, sub FROM push_subs WHERE member_id = ?', to.id).toArray();
    if (subs.length === 0) return false;
    const key = `${from.id}>${to.id}`;
    if (Date.now() - (this.lastPush.get(key) || 0) < PUSH_THROTTLE_MS) return true;
    this.lastPush.set(key, Date.now());
    this.push(subs, {
      title: `${from.name} wants to talk`,
      body: where ? `${from.name} is talking ${where}. Open Talky to listen.` : 'Open Talky to hear them.',
      tag: `talk-${from.id}`,
      url: '/',
    });
    return true;
  }

  /** Tell admins (who have notifications on) that someone is waiting to join. */
  private notifyAdmins(name: string): void {
    if (!pushConfigured(this.env)) return;
    const subs = this.sql
      .exec<{ endpoint: string; sub: string }>('SELECT p.endpoint, p.sub FROM push_subs p JOIN members m ON m.id = p.member_id WHERE m.admin = 1')
      .toArray();
    if (subs.length) this.push(subs, { title: `${name} wants to join Talky`, body: 'Open Talky to approve or decline.', tag: 'join-request', url: '/' });
  }

  private push(subs: { endpoint: string; sub: string }[], data: Record<string, unknown>): void {
    this.ctx.waitUntil(
      Promise.all(
        subs.map(async (row) => {
          const outcome = await sendPush(this.env, JSON.parse(row.sub), data);
          if (outcome === 'gone') this.sql.exec('DELETE FROM push_subs WHERE endpoint = ?', row.endpoint);
        }),
      ),
    );
  }

  // ---------------------------------------------------------------- state

  private leave(ws: WebSocket): void {
    const att = ws.deserializeAttachment() as Attachment | null;
    if (!att) return;
    try { ws.serializeAttachment(null); } catch {}
    this.sql.exec('UPDATE members SET last_seen = ? WHERE id = ?', Date.now(), att.mid);
    // If the same app instance already has a newer socket, it never really left.
    const stillHere = this.ctx.getWebSockets(`p:${att.pid}`).some((s) => s !== ws && s.deserializeAttachment());
    if (!stillHere) {
      this.broadcast({ t: 'peer-leave', pid: att.pid }, (a) => a.pid !== att.pid);
      // The active device went away: all of that person's other devices play again.
      if (this.activePid(att.mid, false) === att.pid) {
        this.sql.exec('DELETE FROM active_devices WHERE member_id = ?', att.mid);
        this.broadcast({ t: 'active', mid: att.mid, pid: null });
      }
    }
  }

  /** The device a person last talked on, if it's still connected (`liveOnly`). */
  private activePid(mid: string, liveOnly = true): string | null {
    const pid = this.sql.exec<{ pid: string }>('SELECT pid FROM active_devices WHERE member_id = ?', mid).toArray()[0]?.pid ?? null;
    if (!pid || !liveOnly) return pid;
    return this.ctx.getWebSockets(`p:${pid}`).some((s) => s.deserializeAttachment()) ? pid : null;
  }

  private setActive(mid: string, pid: string): void {
    if (this.activePid(mid, false) === pid) return;
    this.sql.exec('INSERT OR REPLACE INTO active_devices (member_id, pid) VALUES (?, ?)', mid, pid);
    this.broadcast({ t: 'active', mid, pid });
  }

  private activeMap(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const r of this.sql.exec<{ member_id: string }>('SELECT member_id FROM active_devices').toArray()) {
      const pid = this.activePid(r.member_id);
      if (pid) out[r.member_id] = pid;
    }
    return out;
  }

  private livePeers(): PeerInfo[] {
    const out: PeerInfo[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a && ws.readyState === WebSocket.OPEN) out.push({ pid: a.pid, mid: a.mid, hidden: a.hidden });
    }
    return out;
  }

  private member(id: string): Member | null {
    return this.members().find((m) => m.id === id) ?? null;
  }

  private members(): Member[] {
    const withPush = new Set(this.sql.exec<{ member_id: string }>('SELECT DISTINCT member_id FROM push_subs').toArray().map((r) => r.member_id));
    return this.sql
      .exec<{ id: string; name: string; color: string; photo: string | null; status: string; last_seen: number; admin: number; installed: number }>(
        'SELECT id, name, color, photo, status, last_seen, admin, installed FROM members ORDER BY name_key',
      )
      .toArray()
      .map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        photo: r.photo,
        status: r.status === 'dnd' ? 'dnd' : 'available',
        push: withPush.has(r.id),
        admin: r.admin === 1,
        installed: r.installed === 1,
        lastSeen: r.last_seen,
      }));
  }

  private groups(): Group[] {
    const rows = this.sql
      .exec<{ id: string; name: string; owner: string | null; instant: number; last_used: number | null }>(
        'SELECT id, name, owner, instant, last_used FROM groups ORDER BY created',
      )
      .toArray();
    const gm = this.sql.exec<{ group_id: string; member_id: string; added_by: string | null }>('SELECT group_id, member_id, added_by FROM group_members').toArray();
    const cutoff = Date.now() - INSTANT_TTL_MS;
    return rows
      .filter((g) => !g.instant || (g.last_used ?? 0) >= cutoff) // expired instant groups are gone even before the sweep
      .map((g) => {
        const mine = gm.filter((x) => x.group_id === g.id);
        return {
          id: g.id,
          name: g.name,
          owner: g.owner,
          members: mine.map((x) => x.member_id),
          added: Object.fromEntries(mine.map((x) => [x.member_id, x.added_by])),
          ...(g.instant ? { instant: true, lastUsed: g.last_used ?? 0 } : {}),
        };
      });
  }

  /** Delete instant groups after 10 minutes of quiet. Returns true when something was removed. */
  private pruneInstant(): boolean {
    const old = this.sql
      .exec<{ id: string }>('SELECT id FROM groups WHERE instant = 1 AND COALESCE(last_used, 0) < ?', Date.now() - INSTANT_TTL_MS)
      .toArray();
    for (const g of old) this.deleteGroup(g.id);
    return old.length > 0;
  }

  /** The live instant group with exactly these people, or a new one (the sender's pick, as soon as they talk). */
  private instantFor(sender: Member, ids: string[]): Group | null {
    const set = new Set([...ids, sender.id]);
    const same = this.groups().find((g) => g.instant && g.members.length === set.size && g.members.every((m) => set.has(m)));
    if (same) return same;
    // A new pick: only people the sender can already see (shares a group with, or an admin).
    const visible = this.visibleIds(sender.id);
    const members = this.members();
    if (![...set].every((id) => visible.has(id) && members.some((m) => m.id === id))) return null;
    if (set.size < 2) return null;
    const count = this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM groups WHERE instant = 1').one().n;
    if (count >= MAX_INSTANT) {
      const oldest = this.sql.exec<{ id: string }>('SELECT id FROM groups WHERE instant = 1 ORDER BY last_used LIMIT 1').toArray()[0];
      if (oldest) this.deleteGroup(oldest.id);
    }
    const id = randomId();
    const names = members.filter((m) => set.has(m.id)).map((m) => m.name);
    this.sql.exec('INSERT INTO groups (id, name, owner, created, instant, last_used) VALUES (?, ?, ?, ?, 1, ?)', id, names.join(', ').slice(0, 60), sender.id, Date.now(), Date.now());
    for (const m of set) this.sql.exec('INSERT INTO group_members (group_id, member_id, added_by) VALUES (?, ?, ?)', id, m, m === sender.id ? null : sender.id);
    return this.group(id);
  }

  private group(id: string): Group | null {
    return this.groups().find((g) => g.id === id) ?? null;
  }

  /** A usable invite, or why it isn't usable. */
  private openInvite(code: string): { code: string; group: Group; by: Member | null } | { error: string } {
    if (!/^[A-Za-z0-9_-]{8,40}$/.test(code)) return { error: 'This invite link is not valid.' };
    const row = this.sql.exec<{ group_id: string; created_by: string }>('SELECT group_id, created_by FROM invites WHERE code = ?', code).toArray()[0];
    if (!row) return { error: 'This invite link was reset or no longer works. Ask your teammate for their current link.' };
    const group = this.group(row.group_id);
    const by = this.member(row.created_by);
    if (!group) return { error: 'The group for this invite no longer exists.' };
    // A link only works while the person who shared it is still in the group (or an admin).
    if (!by || (!group.members.includes(by.id) && !by.admin)) return { error: 'This invite link no longer works. Ask a teammate in the group for theirs.' };
    return { code, group, by };
  }

  private invites(): Invite[] {
    return this.sql
      .exec<{ code: string; group_id: string; created_by: string; expires: number }>(
        'SELECT code, group_id, created_by, expires FROM invites ORDER BY created',
      )
      .toArray()
      .map((r) => ({ code: r.code, group: r.group_id, by: r.created_by, expires: r.expires }));
  }

  private request(id: string): JoinRequest | null {
    return this.requests().find((r) => r.id === id) ?? null;
  }

  private requests(): JoinRequest[] {
    const byName = new Map(this.members().map((m) => [m.name.toLowerCase(), m.id]));
    return this.sql
      .exec<{ id: string; name: string; name_key: string; color: string; photo: string | null; created: number; invite_group: string | null; invited_by: string | null }>(
        "SELECT id, name, name_key, color, photo, created, invite_group, invited_by FROM join_requests WHERE status = 'pending' ORDER BY created",
      )
      .toArray()
      .map((r) => ({
        id: r.id,
        name: r.name,
        color: r.color,
        photo: r.photo,
        existingMember: byName.get(r.name_key) ?? null,
        invitedBy: r.invited_by,
        inviteGroup: r.invite_group,
        created: r.created,
      }));
  }

  /** What one member is allowed to see: people sharing a group with them and their own groups.
   *  Admins see the whole team, every group and the join requests. */
  private mutes(): { muter: string; muted: string }[] {
    return this.sql.exec<{ muter: string; muted: string }>('SELECT muter, muted FROM mutes').toArray();
  }

  private stateFor(
    mid: string,
    cache?: { members: Member[]; groups: Group[]; requests: JoinRequest[]; invites?: Invite[]; mutes?: { muter: string; muted: string }[] },
  ): TeamState {
    const members = cache?.members ?? this.members();
    const groups = cache?.groups ?? this.groups();
    const admin = members.find((m) => m.id === mid)?.admin ?? false;
    const visible = this.visibleIds(mid, { members, groups });
    return {
      members: members.filter((m) => visible.has(m.id)),
      // Instant groups: only the people in them see them (admins included).
      groups: groups.filter((g) => g.members.includes(mid) || (admin && !g.instant)),
      requests: admin ? (cache?.requests ?? this.requests()) : [],
      invites: (cache?.invites ?? this.invites()).filter((i) => admin || i.by === mid),
      muted: (cache?.mutes ?? this.mutes()).filter((x) => x.muter === mid && visible.has(x.muted)).map((x) => x.muted),
      mutedBy: (cache?.mutes ?? this.mutes()).filter((x) => x.muted === mid && visible.has(x.muter)).map((x) => x.muter),
    };
  }

  private broadcastState(): void {
    const cache = { members: this.members(), groups: this.groups(), requests: this.requests(), invites: this.invites(), mutes: this.mutes() };
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (a) this.send(ws, { t: 'state', state: this.stateFor(a.mid, cache) });
    }
  }

  private send(ws: WebSocket, msg: ServerMsg): void {
    try { ws.send(JSON.stringify(msg)); } catch {}
  }

  private broadcast(msg: ServerMsg, filter?: (a: Attachment) => boolean): void {
    const data = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment() as Attachment | null;
      if (!a || (filter && !filter(a))) continue;
      try { ws.send(data); } catch {}
    }
  }

  private async ensureAlarm(): Promise<void> {
    if (this.ctx.getWebSockets().length === 0) return;
    const current = await this.ctx.storage.getAlarm();
    if (current === null) await this.ctx.storage.setAlarm(Date.now() + HEARTBEAT_CHECK_MS);
  }
}

function bearer(req: Request): string | undefined {
  return req.headers.get('Authorization')?.replace(/^Bearer /, '') || undefined;
}
