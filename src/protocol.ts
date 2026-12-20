// Messages shared by the browser and the Team Durable Object.

export type Availability = 'available' | 'dnd';

export interface Member {
  id: string;
  name: string;
  color: string;
  photo: string | null;
  status: Availability;
  /** True when the member has at least one push subscription (can be notified while closed). */
  push: boolean;
  /** Admins approve join requests, remove people, promote admins and manage every group. */
  admin: boolean;
  /** Has opened Talky as an installed app (home screen / dock) on at least one device. */
  installed: boolean;
  lastSeen: number;
}

/** A named set of teammates you can hold-to-talk to. Visible only to its members (and admins). */
export interface Group {
  id: string;
  name: string;
  /** Member id of the creator (can edit/delete it), or null if they left the team. */
  owner: string | null;
  members: string[];
  /** Who added each member (they, or an admin, can remove them). null = created the group, or not known. */
  added: Record<string, string | null>;
  /** An instant group: made by picking several people and talking. Only its members see it; gone after 10 min of quiet. */
  instant?: boolean;
  /** Instant groups: when someone last talked in it (server time). */
  lastUsed?: number;
}

/** Someone waiting for an admin: a teammate's name on a new device (or an older request). */
export interface JoinRequest {
  id: string;
  name: string;
  color: string;
  photo: string | null;
  /** Set when the name belongs to an existing teammate: approving signs this device in as them. */
  existingMember: string | null;
  /** Set when they came through a group invite link. */
  invitedBy: string | null;
  inviteGroup: string | null;
  created: number;
}

/** A member's own reusable link to a group. Anyone who opens it picks a name and joins the group. Works until reset. */
export interface Invite {
  code: string;
  group: string;
  by: string;
  /** 0 = never (links work until reset). */
  expires: number;
}

/** Everything about the team that this particular member may see. */
export interface TeamState {
  /** People you can see: everyone who shares a group with you (admins: the whole team). */
  members: Member[];
  groups: Group[];
  /** Only filled in for admins. */
  requests: JoinRequest[];
  /** Your invite links (admins: everyone's). */
  invites: Invite[];
  /** People you muted: you don't hear them. */
  muted?: string[];
  /** People who muted you: they don't hear you, and you can't talk to them. */
  mutedBy?: string[];
}

/** Admin and group actions, sent as POST /api/action with the session token. */
export type Action =
  | { type: 'approve'; request: string; /** Groups to add a new person to (default: the team's first group). */ groups?: string[] }
  | { type: 'decline'; request: string }
  | { type: 'remove-member'; member: string }
  | { type: 'set-admin'; member: string; admin: boolean }
  | { type: 'claim-admin'; code: string }
  | { type: 'group-save'; id?: string; name: string; members: string[] }
  | { type: 'group-delete'; id: string }
  | { type: 'group-leave'; id: string }
  /** Your link to a group (the same one each time). */
  | { type: 'invite-create'; group: string }
  /** A one-time link (30 min) that signs me in on another device, e.g. the iPhone Home Screen app. */
  | { type: 'signin-link' }
  /** Join a group through its link when you're already on the team. */
  | { type: 'invite-accept'; code: string }
  /** Stop a link: yours (and get a new one), or, for admins, someone else's. */
  | { type: 'invite-reset'; group: string; by?: string }
  | { type: 'invite-revoke'; code: string }
  /** Take someone out of a group (admins, or whoever added them). */
  | { type: 'group-remove'; group: string; member: string }
  /** "Save as group": keep an instant group as an ordinary group with this name. */
  | { type: 'group-keep'; id: string; name: string }
  /** Stop hearing someone (they are told). */
  | { type: 'mute'; member: string; on: boolean }
  /** Send an offline teammate a "please come online" notification. */
  | { type: 'nudge'; member: string }
  /** Register this device for notifications (used by onboarding, before the live connection exists). */
  | { type: 'push-subscribe'; sub: PushSubJSON };

/** One open app instance (a device/tab). A member can have several. */
export interface PeerInfo {
  pid: string;
  mid: string;
  /** Talky is open on that device but not in front (background tab, minimised). */
  hidden?: boolean;
}

export type ClientMsg =
  | { t: 'signal'; to: string; d: unknown }
  | {
      t: 'talk';
      on: boolean;
      /** 'g:<group id>' (a group, saved or instant), 'p:<mid>,<mid>' (several people → their instant group),
       *  a member id (one person), or the older 'g:<group id>:<mid>' (one person inside a group). */
      to: string;
      /** The voice effect on this talk (one of VOICE_FX), so listeners know why it sounds different. */
      fx?: string;
    }
  /** A quick emoji or a short fun sound to whoever is picked (same targets as talk). */
  | { t: 'fun'; to: string; kind: FunKind; v: string; /** Emoji held down: a big burst. */ big?: boolean }
  | { t: 'status'; status: Availability }
  | { t: 'visibility'; hidden: boolean }
  | { t: 'client'; standalone: boolean }
  /** "Play here": make this device the one that plays teammates' voices for me. */
  | { t: 'active' }
  | { t: 'push-sub'; sub: PushSubJSON | null; endpoint?: string };

export interface PushSubJSON {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export type ServerMsg =
  | {
      t: 'welcome';
      you: { mid: string; pid: string };
      state: TeamState;
      /** Legacy (pre-groups clients read this until they update). */
      members?: Member[];
      peers: PeerInfo[];
      ice: RTCIceServerLike[];
      turn: boolean;
      vapid: string | null;
      /** Per member: the device (pid) their incoming voice plays on. Missing = all their devices. */
      active?: Record<string, string>;
      now: number;
    }
  | { t: 'state'; state: TeamState }
  | { t: 'peer-join'; peer: PeerInfo }
  | { t: 'peer-leave'; pid: string }
  | { t: 'peer-hidden'; pid: string; hidden: boolean }
  | { t: 'signal'; from: string; d: unknown }
  | { t: 'talk'; on: boolean; from: string; fromPid: string; /** 'group' = the whole group; 'you' = just you (or a few people) */ to: 'you' | 'group'; group?: string; fx?: string }
  /** An emoji or a fun sound from a teammate. */
  | { t: 'fun'; from: string; kind: FunKind; v: string; big?: boolean; to: 'you' | 'group'; group?: string }
  | { t: 'talk-result'; to: string; denied: string[]; notified: string[] }
  /** Someone asked you to come online / to turn off Do not disturb. */
  | { t: 'nudge'; from: string }
  /** A person's active device changed (they talked on it, or chose "Play here"); null = all their devices again. */
  | { t: 'active'; mid: string; pid: string | null }
  | { t: 'error'; message: string };

export interface RTCIceServerLike {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export const WS_PROTOCOL = 'talky';
/** Close code used when the session token is missing or no longer valid. */
export const CLOSE_AUTH = 4401;
/** Close code used when the same app instance connected again on a newer socket. */
export const CLOSE_REPLACED = 4000;

// ---------------------------------------------------------------- emoji, fun sounds and voice effects

export type FunKind = 'emoji' | 'sound';

/** The emoji you can send: everyday reactions first, then the rude ones. */
export const FUN_EMOJI = ['🔥', '😂', '👍', '❤️', '👏', '😮', '😢', '🎉', '🖕', '💩', '🤬', '🙄', '🤮', '🤡', '💀', '😒', '🥱', '🤦'];

/** Crazy, rude and funny recorded sound effects (clips in /public/sounds, 2.5 s or less); sending one costs only its name. */
export const FUN_SOUNDS: { id: string; icon: string; name: string; secs: number }[] = [
  { id: 'fart-strong', icon: '💨', name: 'Strong fart', secs: 1.4 },
  { id: 'fart-wet', icon: '💦', name: 'Wet fart', secs: 1.1 },
  { id: 'fart-triple', icon: '🍑', name: 'Triple fart', secs: 1.5 },
  { id: 'fart-balloon', icon: '🎈', name: 'Balloon fart', secs: 1.9 },
  { id: 'fart-laugh', icon: '🤭', name: 'Fart + laugh', secs: 2.5 },
  { id: 'flush', icon: '🚽', name: 'Toilet flush', secs: 2.5 },
  { id: 'sneeze', icon: '🤧', name: 'Sneeze', secs: 2.1 },
  { id: 'snore', icon: '😴', name: 'Snore', secs: 1.4 },
  { id: 'kiss', icon: '💋', name: 'Sloppy kiss', secs: 0.6 },
  { id: 'goat', icon: '🐐', name: 'Goat', secs: 0.8 },
  { id: 'rooster', icon: '🐓', name: 'Rooster', secs: 2.5 },
  { id: 'donkey', icon: '🐴', name: 'Donkey', secs: 2.5 },
  { id: 'monkey-laugh', icon: '🐒', name: 'Monkey laugh', secs: 1.8 },
  { id: 'duck-squeak', icon: '🦆', name: 'Rubber duck', secs: 0.7 },
  { id: 'squeaky-toy', icon: '🧸', name: 'Squeaky toy', secs: 1.3 },
  { id: 'clown-horn', icon: '🤡', name: 'Clown horn', secs: 2.5 },
  { id: 'bonk', icon: '🔨', name: 'Bonk', secs: 1.9 },
  { id: 'cartoon-laugh', icon: '😂', name: 'Cartoon laugh', secs: 2.1 },
  { id: 'evil-laugh', icon: '😈', name: 'Evil laugh', secs: 1.7 },
  { id: 'monster-voice', icon: '👹', name: 'Monster voice', secs: 2.5 },
  { id: 'monster-roar', icon: '🦖', name: 'Monster roar', secs: 2.5 },
  { id: 'siren', icon: '🚨', name: 'Siren', secs: 1.8 },
  { id: 'explosion', icon: '💥', name: 'Explosion', secs: 2.5 },
  { id: 'buzzer', icon: '❌', name: 'Wrong buzzer', secs: 2.5 },
];

/** Voice effects for your talks. */
export const VOICE_FX: { id: string; icon: string; name: string; desc: string }[] = [
  { id: 'normal', icon: '🙂', name: 'Normal', desc: 'Your own voice' },
  { id: 'helium', icon: '🎈', name: 'Helium', desc: 'Higher and lighter' },
  { id: 'trailer', icon: '🎬', name: 'Movie trailer', desc: 'Deep, big and polished: "In a world…"' },
  { id: 'dj', icon: '🎙️', name: 'Radio DJ', desc: 'Close, warm and compressed, like on air' },
];

/** Anti-spam: one sound per 3 s, and at most 5 emoji per 10 s, per person. */
export const FUN_SOUND_GAP_MS = 3000;
export const FUN_EMOJI_MAX = 5;
export const FUN_EMOJI_WINDOW_MS = 10_000;
