import type { Action, Member } from './protocol';
import { load, save, teamQuery } from './storage';

export interface Session {
  token: string;
  member: Member;
}

export function getSession(): Session | null {
  return load<Session | null>('session', null);
}

export function setSession(s: Session | null): void {
  save('session', s);
}

export type JoinResult = { kind: 'joined'; session: Session } | { kind: 'pending'; requestToken: string };

/** A join request waiting for an admin, remembered so a reload keeps waiting. */
export interface Pending {
  requestToken: string;
  name: string;
}

export function getPending(): Pending | null {
  return load<Pending | null>('pending', null);
}

export function setPending(p: Pending | null): void {
  save('pending', p);
}

async function request(path: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init);
  } catch {
    throw new Error(navigator.onLine === false ? 'You are offline. Connect to the internet and try again.' : "Can't reach Talky. Check your connection and try again.");
  }
}

export async function join(body: {
  name: string;
  color: string;
  photo: string | null;
  invite?: string;
  adminCode?: string;
  /** "Yes, that's me on a new device" when the name is already taken. */
  existing?: boolean;
}): Promise<JoinResult> {
  const res = await request(`/api/join${teamQuery()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as {
    token?: string;
    member?: Member;
    pending?: boolean;
    requestToken?: string;
    error?: string;
    nameTaken?: boolean;
  };
  if (data.nameTaken) throw Object.assign(new Error(data.error || 'That name is taken.'), { nameTaken: true });
  if (res.ok && data.pending && data.requestToken) {
    setPending({ requestToken: data.requestToken, name: body.name });
    return { kind: 'pending', requestToken: data.requestToken };
  }
  if (!res.ok || !data.token || !data.member) throw new Error(data.error || `Something went wrong (${res.status}).`);
  const s = { token: data.token, member: data.member };
  setSession(s);
  return { kind: 'joined', session: s };
}

/** Ask whether an admin has decided on our join request. */
export async function joinStatus(requestToken: string): Promise<{ status: 'pending' } | { status: 'declined' } | { status: 'approved'; session: Session }> {
  const res = await request(`/api/join/status${teamQuery()}`, { headers: { Authorization: `Bearer ${requestToken}` } });
  const data = (await res.json().catch(() => ({}))) as { status?: string; token?: string; member?: Member };
  if (data.status === 'approved' && data.token && data.member) {
    const session = { token: data.token, member: data.member };
    setSession(session);
    setPending(null);
    return { status: 'approved', session };
  }
  if (data.status === 'declined') {
    setPending(null);
    return { status: 'declined' };
  }
  return { status: 'pending' };
}

/** Admin and group actions. Throws with a readable message when the server refuses. */
export async function act(action: Action): Promise<{ id?: string; code?: string; name?: string }> {
  const token = getSession()?.token;
  const res = await request(`/api/action${teamQuery()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(action),
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string; id?: string; code?: string; name?: string };
  if (!res.ok) throw new Error(data.error || `Something went wrong (${res.status}).`);
  return data;
}

/** What an invite link is for, so the join screen can say who invited you. */
export async function inviteInfo(code: string): Promise<{ group: string; by: string } | { error: string }> {
  const res = await request(`/api/invite?code=${encodeURIComponent(code)}${teamQuery('&')}`, {});
  const data = (await res.json().catch(() => ({}))) as { group?: string; by?: string; error?: string };
  return res.ok && data.group ? { group: data.group, by: data.by ?? 'A teammate' } : { error: data.error || 'This invite link is not valid.' };
}

/** An invite code from the link this page was opened with (?invite=…), remembered until used. */
export function takeInviteFromUrl(): string | null {
  const url = new URL(location.href);
  const code = url.searchParams.get('invite');
  if (code) {
    save('invite', code);
    url.searchParams.delete('invite');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
  return load<string | null>('invite', null);
}

/** Use a one-time sign-in link made on another of my devices. */
export async function signinWithCode(code: string): Promise<Session> {
  const res = await request(`/api/signin${teamQuery()}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
  const data = (await res.json().catch(() => ({}))) as { token?: string; member?: Member; error?: string };
  if (!res.ok || !data.token || !data.member) throw new Error(data.error || `Something went wrong (${res.status}).`);
  const s = { token: data.token, member: data.member };
  setSession(s);
  return s;
}

/** A pasted link (or bare code): an invite to a group, or a one-time sign-in. */
export function parseTalkyLink(text: string): { invite: string } | { signin: string } | null {
  const t = text.trim();
  try {
    const u = new URL(t);
    const invite = u.searchParams.get('invite');
    const signin = u.searchParams.get('signin');
    if (signin) return { signin };
    if (invite) return { invite };
  } catch {
    /* not a URL */
  }
  return /^[A-Za-z0-9_-]{8,40}$/.test(t) ? { invite: t } : null;
}

export function signinLink(code: string): string {
  return `${location.origin}/?signin=${code}`;
}

export function inviteLink(code: string): string {
  return `${location.origin}/?invite=${code}`;
}

/** Resize a picked image to a small square JPEG data URL (keeps the team store tiny). */
export function shrinkPhoto(file: File, size = 128): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const g = c.getContext('2d')!;
      const side = Math.min(img.width, img.height);
      g.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('That file is not an image Talky can read.'));
    };
    img.src = url;
  });
}

/** Remove this member from the team for everyone (all their devices). */
export async function leaveTeam(token: string): Promise<void> {
  const res = await fetch(`/api/me${teamQuery()}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok && res.status !== 401) throw new Error(`Could not leave the team (${res.status}).`);
  setSession(null);
}
