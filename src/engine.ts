// The realtime core: signalling WebSocket + a WebRTC mesh with one always-open
// peer connection per teammate device. Pressing talk never creates a connection;
// it only switches on the per-peer microphone clone(s) for the chosen target.
import type { Availability, ClientMsg, FunKind, Group, Invite, JoinRequest, Member, RTCIceServerLike, ServerMsg, TeamState } from './protocol';
import { CLOSE_AUTH, CLOSE_REPLACED, FUN_EMOJI_MAX, FUN_EMOJI_WINDOW_MS, FUN_SOUND_GAP_MS, VOICE_FX, WS_PROTOCOL } from './protocol';
import { beep, comeToTalky, doorbell } from './audio';
import { load, save, teamQuery } from './storage';
import { newerVersionAvailable } from './update';
import { isStandalone } from './platform';
import { getMic, micErrorText } from './mic';
import { playFunSound } from './fun';
import { buildFx, preloadFx, type FxChain } from './voicefx';

export type ConnState = 'connecting' | 'online' | 'offline';

interface SignalData {
  /** Session number of the sender's peer connection. Newer sessions replace older ones. */
  s: number;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export interface Incoming {
  from: string;
  fromPid: string;
  to: 'you' | 'group';
  /** Group id when to === 'group'. */
  group?: string;
  since: number;
  /** Their voice effect (e.g. 'robot'), if any. */
  fx?: string;
}

/** An emoji or a fun sound that arrived (shown for a few seconds). */
export interface FunEvent {
  id: number;
  from: string;
  kind: FunKind;
  v: string;
  big?: boolean;
  to: 'you' | 'group';
  group?: string;
  at: number;
  /** Why a sound didn't play out loud here: I'm on Do not disturb, or I turned teammates' sounds off. */
  quiet?: 'dnd' | 'off';
}

/** How long an arrived emoji/sound stays on screen. */
export const FUN_SHOW_MS = 3500;

/** Emoji & sounds settings (this device). */
export const funPrefs = () => ({
  sounds: load('funSounds', true),
  bursts: load('funBursts', true),
  onDnd: load('funOnDnd', false),
  volume: load('funVolume', 0.7),
});

export interface TalkNotice {
  at: number;
  denied: string[];
  notified: string[];
}

const PING_MS = 10_000;
const PONG_TIMEOUT_MS = 25_000;
/** A connection that isn't up after this long is rebuilt (lost signalling messages, failed ICE restart). */
const RESET_AFTER_MS = 10_000;
const LEAVE_GRACE_MS = 15_000;
/** The microphone closes after this much quiet (so the "mic in use" indicator only shows around talking). */
const micIdleMs = () => load<number>('micIdleMs', 10_000);
/** Instant groups disappear after this much quiet (the server removes them too). */
export const INSTANT_TTL_MS = 10 * 60_000;
/** Start/end sounds play once per conversation: again only after this much quiet. */
const soundGap = () => load<number>('soundGapMs', 60_000);

class Peer {
  pc: RTCPeerConnection;
  sender: RTCRtpSender;
  clone: MediaStreamTrack | null;
  /** One <audio> per incoming track, so a second (silent) track can never replace the one carrying voice. */
  audios: HTMLAudioElement[] = [];
  makingOffer = false;
  ignoreOffer = false;
  sending = false;
  /** I muted this teammate: their voice is never played. */
  muted = false;
  queue: Promise<void> = Promise.resolve();
  timers: ReturnType<typeof setTimeout>[] = [];
  closed = false;

  constructor(
    readonly pid: string,
    readonly session: number,
    readonly polite: boolean,
    ice: RTCIceServerLike[],
    mic: MediaStreamTrack | null,
    private onPlayBlocked: () => void,
  ) {
    this.pc = new RTCPeerConnection(rtcConfig(ice));
    // Our own send transceiver. The remote side has its own, so each direction is independent.
    const tr = this.pc.addTransceiver('audio', { direction: 'sendrecv' });
    this.sender = tr.sender;
    // Each peer gets its own clone of the mic, disabled until we talk to this peer.
    this.clone = mic ? mic.clone() : null;
    if (this.clone) this.clone.enabled = false;

    this.pc.ontrack = (e) => {
      if (this.audios.some((a) => (a.srcObject as MediaStream | null)?.getTracks()[0] === e.track)) return;
      const audio = new Audio();
      audio.autoplay = true;
      audio.setAttribute('playsinline', '');
      audio.dataset.peer = this.pid;
      audio.muted = this.muted;
      audio.srcObject = new MediaStream([e.track]);
      document.body.appendChild(audio);
      this.audios.push(audio);
      this.play();
    };
  }

  /** Start (or restart) playback; reports when the browser's autoplay policy blocks it. */
  play(): void {
    for (const a of this.audios) {
      if (!a.paused) continue;
      a.play().catch((e: DOMException) => {
        if (e?.name === 'NotAllowedError') this.onPlayBlocked();
      });
    }
  }

  /** The microphone arrived after this connection was made (Talky asks for it on the first press). */
  attachMic(mic: MediaStreamTrack): void {
    if (this.closed) return;
    this.clone?.stop();
    this.clone = mic.clone();
    this.clone.enabled = this.sending;
    if (this.sending) void this.sender.replaceTrack(this.clone).catch(() => {});
  }

  /** The microphone closed: stop this peer's copy too. */
  detachMic(): void {
    if (!this.clone) return;
    void this.sender.replaceTrack(null).catch(() => {});
    this.clone.stop();
    this.clone = null;
  }

  setMuted(on: boolean): void {
    this.muted = on;
    for (const a of this.audios) a.muted = on;
  }

  /** Enable/disable sending to this peer. Detaching the track stops RTP entirely (no silent packets). */
  setSending(on: boolean): void {
    if (this.sending === on || this.closed) return;
    this.sending = on;
    if (this.clone) this.clone.enabled = on;
    void this.sender.replaceTrack(on ? this.clone : null).catch(() => {});
  }

  close(): void {
    this.closed = true;
    this.timers.forEach(clearTimeout);
    try { this.pc.close(); } catch {}
    this.clone?.stop();
    for (const a of this.audios) {
      a.srcObject = null;
      a.remove();
    }
    this.audios = [];
  }
}

export class Engine {
  conn: ConnState = 'connecting';
  me: { mid: string; pid: string } | null = null;
  members: Member[] = [];
  /** Groups I'm in (admins: every group). */
  groups: Group[] = [];
  /** People waiting for approval (admins only). */
  requests: JoinRequest[] = [];
  /** Open invite links I made (admins: all). */
  invites: Invite[] = [];
  /** Per person: the one device (pid) their incoming voice plays on — the one they last talked on. */
  activePid = new Map<string, string>();
  /** People I muted (I don't hear them) and people who muted me (they don't hear me). */
  muted = new Set<string>();
  mutedBy = new Set<string>();
  /** pid -> member id of every other app instance that is online right now. */
  presence = new Map<string, string>();
  /** App instances that are open but in the background. */
  hiddenPids = new Set<string>();
  peers = new Map<string, Peer>();
  incoming = new Map<string, Incoming>();
  talking: { to: string; since: number } | null = null;
  notice: TalkNotice | null = null;
  authFailed = false;
  /** True once the first welcome arrived (to word the banner "Connecting" vs "Reconnecting"). */
  everOnline = false;
  turn = false;
  vapid: string | null = null;
  micError: string | null = null;
  /** Someone asked me to come online / turn off Do not disturb. */
  nudgedBy: { from: string; at: number } | null = null;
  /** A newer build of the app has been deployed. */
  updateAvailable = false;
  /** The browser refused to play incoming voice until the user taps the page. */
  audioBlocked = false;

  private ws: WebSocket | null = null;
  private ice: RTCIceServerLike[] = [{ urls: 'stun:stun.l.google.com:19302' }];
  private clockOffset = 0;
  private attempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private lastPong = 0;
  private leaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private stopped = false;
  readonly pid = randomPid();
  /** When I last pressed/released talk, and whether this press made a sound. */
  private lastOwnTalk = 0;
  private ownChimed = false;
  /** Per teammate: when I last heard them start/stop, and which current talks rang. */
  private lastHeard = new Map<string, number>();
  private incomingChimed = new Set<string>();

  constructor(
    private token: string,
    public mic: MediaStreamTrack | null,
  ) {
    window.addEventListener('online', this.onNetworkBack);
    document.addEventListener('visibilitychange', this.onVisibility);
    if (mic) this.watchMic(mic);
    if (this.voiceFx !== 'normal') preloadFx();
  }

  private watchMic(mic: MediaStreamTrack): void {
    mic.addEventListener('ended', () => {
      if (mic !== this.mic) return; // an old track we already replaced
      this.micLost = true;
      this.micError = 'Your microphone was disconnected.';
      this.emit();
    });
  }

  /** The microphone stopped (unplugged, taken by another app…): the banner offers Reconnect. */
  micLost = false;

  /** My voice effect for every talk ('normal' = none). The processed track is what peers get. */
  voiceFx: string = VOICE_FX.some((v) => v.id === load('voiceFx', 'normal')) ? load('voiceFx', 'normal') : 'normal';
  private fx: FxChain | null = null;
  /** Emoji and sounds that arrived recently. */
  funEvents: FunEvent[] = [];
  private funSeq = 0;
  private lastFunSound = 0;
  private funEmoji: number[] = [];

  /** The effect on my voice right now. */
  fxInUse(): string {
    return this.voiceFx;
  }

  /** What peers are sent: the microphone, through the voice effect if one is on. Rebuilds the effect chain. */
  private outTrack(): MediaStreamTrack | null {
    this.fx?.stop();
    this.fx = this.mic ? buildFx(this.mic, this.fxInUse()) : null;
    return this.fx?.track ?? this.mic;
  }

  /** Swap the effect on an open microphone (every connection keeps running). */
  private reattachFx(): void {
    if (!this.mic) return;
    const out = this.outTrack();
    if (out) for (const p of this.peers.values()) p.attachMic(out);
    this.applyTalk();
  }

  setVoiceFx(fx: string): void {
    if (fx !== 'normal') preloadFx(); // the clean pitch shifter, ready before the first talk
    this.voiceFx = fx;
    save('voiceFx', fx);
    if (fx !== 'normal') save('voiceFxLast', fx);
    this.reattachFx();
    this.emit();
  }

  /** Milliseconds until another sound may be sent (anti-spam). */
  funSoundWait(): number {
    return Math.max(0, FUN_SOUND_GAP_MS - (Date.now() - this.lastFunSound));
  }

  /** Send an emoji or a fun sound to a talk target. False when it's too soon (anti-spam). */
  sendFun(to: string, kind: FunKind, v: string, big = false): boolean {
    const now = Date.now();
    if (kind === 'sound') {
      if (this.funSoundWait() > 0) return false;
      this.lastFunSound = now;
      playFunSound(v, funPrefs().volume); // you hear your own sound too
    } else {
      this.funEmoji = this.funEmoji.filter((t) => now - t < FUN_EMOJI_WINDOW_MS);
      if (this.funEmoji.length >= FUN_EMOJI_MAX) return false;
      this.funEmoji.push(now);
    }
    this.send({ t: 'fun', to, kind, v, big: big || undefined });
    return true;
  }

  /** Plug in the microphone: the first time (Talky started without it), or a fresh one after it was disconnected.
   *  Every connection keeps running; only the track that is sent changes. */
  setMic(mic: MediaStreamTrack): void {
    const old = this.mic;
    this.mic = mic;
    this.micError = null;
    this.micLost = false;
    this.watchMic(mic);
    const out = this.outTrack();
    for (const p of this.peers.values()) p.attachMic(out ?? mic);
    old?.stop();
    this.applyTalk();
    this.scheduleMicClose();
    this.emit();
  }

  private micTimer: ReturnType<typeof setTimeout> | null = null;
  private opening: Promise<boolean> | null = null;
  /** A press that is waiting for the microphone to open. */
  private pendingTalk: string | null = null;

  /** Open the microphone (no prompt once the browser has allowed it). */
  openMic(): Promise<boolean> {
    if (this.mic) return Promise.resolve(true);
    this.opening ??= getMic()
      .then((track) => {
        this.setMic(track);
        return true;
      })
      .catch((e: DOMException) => {
        this.setMicError(micErrorText(e));
        return false;
      })
      .finally(() => {
        this.opening = null;
      });
    return this.opening;
  }

  /** Close the microphone after a quiet spell (not while talking). */
  private scheduleMicClose(): void {
    if (this.micTimer) clearTimeout(this.micTimer);
    this.micTimer = setTimeout(() => {
      this.micTimer = null;
      if (this.talking || !this.mic) return;
      const mic = this.mic;
      this.mic = null;
      for (const p of this.peers.values()) p.detachMic();
      this.fx?.stop();
      this.fx = null;
      mic.stop();
      this.emit();
    }, micIdleMs());
  }

  /** Another of my devices is the active one: voices play there, not here. */
  playingElsewhere(): boolean {
    const mine = this.me ? this.activePid.get(this.me.mid) : undefined;
    return Boolean(mine && mine !== this.pid);
  }

  /** "Play here": make this device the one that plays teammates' voices. */
  playHere(): void {
    if (this.me) this.activePid.set(this.me.mid, this.pid);
    this.send({ t: 'active' });
    this.applyTalk();
    this.emit();
  }

  setMicError(text: string | null): void {
    this.micError = text;
    this.emit();
  }

  // ------------------------------------------------------------ subscriptions

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.listeners.forEach((fn) => fn());
  }

  // ------------------------------------------------------------ signalling socket

  start(): void {
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.stopTalk();
    window.removeEventListener('online', this.onNetworkBack);
    document.removeEventListener('visibilitychange', this.onVisibility);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close(1000);
    this.peers.forEach((p) => p.close());
    this.peers.clear();
    if (this.micTimer) clearTimeout(this.micTimer);
    this.fx?.stop();
    this.mic?.stop();
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.setConn('connecting');
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/ws?pid=${this.pid}${teamQuery('&')}`;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, [WS_PROTOCOL, this.token]);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    // A socket can hang in CONNECTING (captive portals, network switches) without ever closing.
    // Give up after 8 s without a welcome and try again.
    const watchdog = setTimeout(() => {
      if (this.ws === ws && this.conn !== 'online') ws.close();
    }, 8000);
    ws.addEventListener('close', () => clearTimeout(watchdog));
    ws.onmessage = (e) => {
      if (ws !== this.ws) return;
      if (e.data === 'pong') {
        this.lastPong = Date.now();
        return;
      }
      try {
        this.onMessage(JSON.parse(e.data) as ServerMsg);
      } catch (err) {
        console.warn('bad message', err);
      }
    };
    ws.onclose = (e) => {
      if (ws !== this.ws) return;
      this.ws = null;
      if (this.pingTimer) clearInterval(this.pingTimer);
      if (e.code === CLOSE_AUTH) {
        this.authFailed = true;
        this.setConn('offline');
        return;
      }
      if (e.code === CLOSE_REPLACED) return;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer) return;
    this.setConn(navigator.onLine === false ? 'offline' : 'connecting');
    const base = Math.min(15_000, 500 * 2 ** this.attempts++);
    this.reconnectTimer = setTimeout(() => this.connect(), base * (0.7 + Math.random() * 0.6));
  }

  private onNetworkBack = () => {
    if (!this.ws || this.ws.readyState > WebSocket.OPEN) {
      this.attempts = 0;
      this.connect();
    }
  };

  private onVisibility = () => {
    const hidden = document.visibilityState === 'hidden';
    if (hidden) this.stopTalk();
    this.send({ t: 'visibility', hidden });
    if (!hidden) this.onNetworkBack();
  };

  private send(msg: ClientMsg): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  private setConn(c: ConnState): void {
    if (this.conn !== c) {
      this.conn = c;
      this.emit();
    }
  }

  private onMessage(msg: ServerMsg): void {
    switch (msg.t) {
      case 'welcome': {
        this.attempts = 0;
        this.everOnline = true;
        this.me = msg.you;
        this.activePid = new Map(Object.entries(msg.active ?? {}));
        this.applyState(msg.state);
        this.clockOffset = msg.now - Date.now();
        this.turn = msg.turn;
        this.vapid = msg.vapid;
        this.ice = msg.ice;
        this.setConn('online');
        this.lastPong = Date.now();
        if (this.pingTimer) clearInterval(this.pingTimer);
        this.pingTimer = setInterval(() => {
          if (Date.now() - this.lastPong > PONG_TIMEOUT_MS) {
            this.ws?.close();
            return;
          }
          if (this.ws?.readyState === WebSocket.OPEN) this.ws.send('ping');
        }, PING_MS);
        if (document.visibilityState === 'hidden') this.send({ t: 'visibility', hidden: true });
        this.send({ t: 'client', standalone: isStandalone });

        // Rebuild the mesh. While our signalling was down the other side may have replaced its end of a
        // connection (and its messages to us were lost), so an old connection that still *looks* connected
        // can be half-dead. A fresh session from the device that connected last is always adopted by the
        // others, so every pair converges on one working connection.
        const listed = new Map(msg.peers.map((p) => [p.pid, p.mid]));
        this.hiddenPids = new Set(msg.peers.filter((p) => p.hidden).map((p) => p.pid));
        for (const pid of [...this.presence.keys()]) if (!listed.has(pid)) this.dropPeer(pid);
        this.presence = listed;
        for (const [pid] of listed) {
          this.clearLeaveTimer(pid);
          this.resetPeer(pid);
        }
        if (this.talking) this.send({ t: 'talk', on: true, to: this.talking.to });
        // Reconnects usually follow a deploy: check whether this copy of the app is out of date.
        void newerVersionAvailable().then((yes) => {
          if (yes && !this.updateAvailable) {
            this.updateAvailable = true;
            this.emit();
          }
        });
        break;
      }
      case 'state':
        this.applyState(msg.state);
        break;
      case 'peer-hidden':
        if (msg.hidden) this.hiddenPids.add(msg.pid);
        else this.hiddenPids.delete(msg.pid);
        break;
      case 'peer-join':
        // The newcomer creates the connection; we answer when its offer arrives.
        this.hiddenPids.delete(msg.peer.pid);
        this.clearLeaveTimer(msg.peer.pid);
        this.presence.set(msg.peer.pid, msg.peer.mid);
        break;
      case 'peer-leave': {
        const mid = this.presence.get(msg.pid);
        this.presence.delete(msg.pid);
        this.hiddenPids.delete(msg.pid);
        for (const [from, inc] of this.incoming) if (inc.fromPid === msg.pid || from === mid) this.incoming.delete(from);
        // Keep the media connection briefly in case it was only a signalling blip.
        this.clearLeaveTimer(msg.pid);
        this.leaveTimers.set(
          msg.pid,
          setTimeout(() => {
            if (!this.presence.has(msg.pid)) this.dropPeer(msg.pid);
          }, LEAVE_GRACE_MS),
        );
        break;
      }
      case 'signal':
        this.onSignal(msg.from, msg.d as SignalData);
        return;
      case 'active':
        if (msg.pid) this.activePid.set(msg.mid, msg.pid);
        else this.activePid.delete(msg.mid);
        this.applyTalk();
        if (this.playingElsewhere()) this.incoming.clear(); // another of my devices took over
        break;
      case 'talk': {
        if (this.muted.has(msg.from)) break;
        if (msg.on && this.playingElsewhere()) break;
        if (msg.on) {
          if (!this.incoming.has(msg.from) && Date.now() - (this.lastHeard.get(msg.from) ?? 0) > soundGap()) {
            doorbell();
            this.incomingChimed.add(msg.from);
          }
          this.lastHeard.set(msg.from, Date.now());
          this.incoming.set(msg.from, { from: msg.from, fromPid: msg.fromPid, to: msg.to, group: msg.group, since: Date.now(), fx: msg.fx });
          this.touchInstant(this.groups.find((g) => g.id === msg.group));
          // Make sure the remote audio is playing (autoplay can be flaky after a reconnect).
          const p = this.peers.get(msg.fromPid);
          p?.play();
        } else if (this.incoming.delete(msg.from)) {
          this.lastHeard.set(msg.from, Date.now());
          if (this.incomingChimed.delete(msg.from)) beep('incoming-end');
        }
        break;
      }
      case 'fun': {
        if (this.muted.has(msg.from)) break;
        const ev: FunEvent = { id: ++this.funSeq, from: msg.from, kind: msg.kind, v: msg.v, big: msg.big, to: msg.to, group: msg.group, at: Date.now() };
        if (msg.kind === 'sound') {
          const prefs = funPrefs();
          if (!prefs.sounds) ev.quiet = 'off';
          else if (this.self()?.status === 'dnd' && !prefs.onDnd) ev.quiet = 'dnd';
          // Only where my voices play; also when Talky is in a background tab or minimised (computers keep playing audio there).
          else if (!this.playingElsewhere()) playFunSound(msg.v, prefs.volume);
        }
        this.funEvents = [...this.funEvents.filter((e) => Date.now() - e.at < FUN_SHOW_MS), ev].slice(-12);
        setTimeout(() => this.emit(), FUN_SHOW_MS + 50); // let it fade from the screen
        break;
      }
      case 'nudge':
        this.nudgedBy = { from: msg.from, at: Date.now() };
        comeToTalky();
        break;
      case 'talk-result':
        if (msg.denied.length || msg.notified.length) {
          this.notice = { at: Date.now(), denied: msg.denied, notified: msg.notified };
          if (msg.denied.length && msg.denied.length === this.targetMembers(msg.to).size) beep('deny');
        }
        break;
      case 'error':
        console.warn('server error', msg.message);
        break;
    }
    this.emit();
  }

  // ------------------------------------------------------------ peer connections

  private newSession(): number {
    // Server-corrected clock so sessions from different devices compare fairly.
    return Math.floor((Date.now() + this.clockOffset) * 1000 + Math.random() * 1000);
  }

  private resetPeer(pid: string, session = this.newSession()): Peer {
    this.peers.get(pid)?.close();
    const p = new Peer(pid, session, this.pid > pid, this.ice, this.fx?.track ?? this.mic, () => {
      if (!this.audioBlocked) {
        this.audioBlocked = true;
        this.emit();
      }
    });
    this.peers.set(pid, p);
    const mid = this.presence.get(pid);
    p.setMuted(Boolean((mid && this.muted.has(mid)) || this.playingElsewhere()));
    const { pc } = p;

    pc.onnegotiationneeded = async () => {
      try {
        p.makingOffer = true;
        await pc.setLocalDescription();
        this.signal(p, { description: pc.localDescription!.toJSON() });
      } catch (e) {
        console.warn('negotiation failed', e);
      } finally {
        p.makingOffer = false;
      }
    };
    pc.onicecandidate = (e) => {
      if (e.candidate) this.signal(p, { candidate: e.candidate.toJSON() });
    };
    pc.onconnectionstatechange = () => {
      if (p.closed) return;
      const st = pc.connectionState;
      p.timers.forEach(clearTimeout);
      p.timers = [];
      if (st === 'disconnected') {
        p.timers.push(setTimeout(() => pc.connectionState === 'disconnected' && pc.restartIce(), 3000));
      } else if (st === 'failed') {
        pc.restartIce();
        // If an ICE restart doesn't recover, start a fresh connection (the other side follows).
        p.timers.push(setTimeout(() => this.presence.has(pid) && pc.connectionState !== 'connected' && this.resetPeer(pid), RESET_AFTER_MS));
      } else if (st === 'new' || st === 'connecting') {
        p.timers.push(setTimeout(() => this.presence.has(pid) && pc.connectionState !== 'connected' && this.resetPeer(pid), RESET_AFTER_MS));
      }
      this.emit();
    };
    p.timers.push(setTimeout(() => this.presence.has(pid) && pc.connectionState !== 'connected' && this.resetPeer(pid), RESET_AFTER_MS));

    this.applyTalk();
    this.emit();
    return p;
  }

  private signal(p: Peer, d: Omit<SignalData, 's'>): void {
    if (p.closed) return;
    this.send({ t: 'signal', to: p.pid, d: { s: p.session, ...d } });
  }

  private onSignal(from: string, d: SignalData): void {
    if (!this.presence.has(from) || typeof d?.s !== 'number') return;
    let p = this.peers.get(from);
    if (!p || d.s > p.session) p = this.resetPeer(from, d.s); // remote started a newer connection: adopt it
    else if (d.s < p.session) return; // stale message from an older connection
    const peer = p;
    peer.queue = peer.queue.then(() => this.handleSignal(peer, d)).catch((e) => console.warn('signal error', e));
  }

  // "Perfect negotiation" (https://w3c.github.io/webrtc-pc/#perfect-negotiation-example)
  private async handleSignal(p: Peer, d: SignalData): Promise<void> {
    if (p.closed) return;
    const { pc } = p;
    if (d.description) {
      const offerCollision = d.description.type === 'offer' && (p.makingOffer || pc.signalingState !== 'stable');
      p.ignoreOffer = !p.polite && offerCollision;
      if (p.ignoreOffer) return;
      await pc.setRemoteDescription(d.description);
      if (d.description.type === 'offer') {
        await pc.setLocalDescription();
        this.signal(p, { description: pc.localDescription!.toJSON() });
      }
    } else if (d.candidate) {
      try {
        await pc.addIceCandidate(d.candidate);
      } catch (e) {
        if (!p.ignoreOffer) console.debug('candidate rejected', e);
      }
    }
  }

  private dropPeer(pid: string): void {
    this.clearLeaveTimer(pid);
    this.peers.get(pid)?.close();
    this.peers.delete(pid);
  }

  private clearLeaveTimer(pid: string): void {
    const t = this.leaveTimers.get(pid);
    if (t) clearTimeout(t);
    this.leaveTimers.delete(pid);
  }

  // ------------------------------------------------------------ talking

  /** Begin talking to a member id or 'all'. Only unmutes; connections already exist. */
  startTalk(to: string): void {
    if (this.talking) return;
    if (!this.mic) {
      // Closed between talks: open it, then start (unless the button was let go meanwhile).
      this.pendingTalk = to;
      void this.openMic().then((ok) => {
        const want = this.pendingTalk;
        this.pendingTalk = null;
        if (ok && want) this.startTalk(want);
      });
      return;
    }
    if (this.micTimer) clearTimeout(this.micTimer);
    this.micTimer = null;
    this.talking = { to, since: Date.now() };
    this.touchInstant(to.startsWith('p:') ? this.instantWith(to.slice(2).split(',')) : this.groups.find((g) => `g:${g.id}` === to));
    if (this.me) this.activePid.set(this.me.mid, this.pid); // talking here makes this my active device
    // Beep only for the first press of a conversation (or after a minute of quiet), not every press.
    this.ownChimed = Date.now() - this.lastOwnTalk > soundGap();
    if (this.ownChimed) beep('start');
    this.lastOwnTalk = Date.now();
    this.send({ t: 'talk', on: true, to, fx: this.fxInUse() !== 'normal' ? this.fxInUse() : undefined });
    this.applyTalk();
    this.emit();
  }

  stopTalk(): void {
    this.pendingTalk = null;
    if (!this.talking) return;
    const { to } = this.talking;
    this.talking = null;
    this.applyTalk();
    this.send({ t: 'talk', on: false, to });
    if (this.ownChimed) beep('end');
    this.ownChimed = false;
    this.lastOwnTalk = Date.now();
    this.scheduleMicClose();
    this.emit();
  }

  /** Member ids a talk target reaches: 'g:<id>' (a group), 'p:<mid>,<mid>' (several people), 'g:<id>:<mid>' or a member id. */
  targetMembers(to: string): Set<string> {
    const me = this.me?.mid;
    if (to.startsWith('p:')) return new Set(to.slice(2).split(',').filter((id) => id && id !== me && !this.mutedBy.has(id)));
    if (to.startsWith('g:')) {
      const [gid, list] = to.slice(2).split(':');
      const g = this.groups.find((x) => x.id === gid);
      if (!g || !me || !g.members.includes(me)) return new Set();
      const pick = list ? new Set(list.split(',')) : null;
      return new Set(g.members.filter((id) => id !== me && (!pick || pick.has(id)) && !this.mutedBy.has(id)));
    }
    return this.mutedBy.has(to) ? new Set() : new Set([to]);
  }

  /** Switch each peer's mic clone on or off to match the current talk target and availability. */
  private applyTalk(): void {
    const targets = this.talking ? this.targetMembers(this.talking.to) : new Set<string>();
    for (const [pid, p] of this.peers) {
      const mid = this.presence.get(pid);
      const m = this.members.find((x) => x.id === mid);
      // To someone on several devices, send only to the one they last talked on.
      const active = m ? this.activePid.get(m.id) : undefined;
      p.setSending(Boolean(m && m.status !== 'dnd' && targets.has(m.id) && (!active || active === pid)));
      p.setMuted(Boolean((mid && this.muted.has(mid)) || this.playingElsewhere()));
    }
  }

  private applyState(state: TeamState): void {
    this.members = state.members;
    this.groups = state.groups;
    this.requests = state.requests;
    this.invites = state.invites ?? [];
    this.muted = new Set(state.muted ?? []);
    this.mutedBy = new Set(state.mutedBy ?? []);
    // Someone I muted who is talking right now goes quiet at once.
    for (const from of [...this.incoming.keys()]) if (this.muted.has(from)) this.incoming.delete(from);
    this.applyTalk();
  }

  // ------------------------------------------------------------ status & push

  setStatus(status: Availability): void {
    const me = this.members.find((m) => m.id === this.me?.mid);
    if (me) me.status = status;
    this.send({ t: 'status', status });
    this.emit();
  }

  sendPushSub(sub: PushSubscriptionJSON | null, endpoint?: string): void {
    this.send({ t: 'push-sub', sub: sub as never, endpoint });
  }

  // ------------------------------------------------------------ queries for the UI

  self(): Member | undefined {
    return this.members.find((m) => m.id === this.me?.mid);
  }

  /** Groups I can talk to — saved ones and live instant ones (admins also see others' groups, for management only). */
  myGroups(): Group[] {
    const now = this.serverNow();
    return this.groups.filter((g) => this.me && g.members.includes(this.me.mid) && (!g.instant || (g.lastUsed ?? 0) + INSTANT_TTL_MS > now));
  }

  /** The live instant group with exactly these people (plus me), if there is one. */
  instantWith(ids: Iterable<string>): Group | undefined {
    const set = new Set(ids);
    if (this.me) set.add(this.me.mid);
    return this.myGroups().find((g) => g.instant && g.members.length === set.size && g.members.every((m) => set.has(m)));
  }

  /** Someone talked in an instant group: it stays alive (mirrors the server, which updates it too). */
  private touchInstant(g: Group | undefined): void {
    if (g?.instant) g.lastUsed = this.serverNow();
  }

  otherMembers(): Member[] {
    return this.members.filter((m) => m.id !== this.me?.mid);
  }

  isOnline(mid: string): boolean {
    for (const m of this.presence.values()) if (m === mid) return true;
    return false;
  }

  /** Online, but Talky is in the background on every one of their devices. */
  isAway(mid: string): boolean {
    let any = false;
    for (const [pid, m] of this.presence) {
      if (m !== mid) continue;
      if (!this.hiddenPids.has(pid)) return false;
      any = true;
    }
    return any;
  }

  /** Best connection state across a member's devices. */
  linkState(mid: string): RTCPeerConnectionState | 'none' {
    let best: RTCPeerConnectionState | 'none' = 'none';
    const rank = ['none', 'closed', 'failed', 'new', 'disconnected', 'connecting', 'connected'];
    for (const [pid, m] of this.presence) {
      if (m !== mid) continue;
      const st = this.peers.get(pid)?.pc.connectionState ?? 'none';
      if (rank.indexOf(st) > rank.indexOf(best)) best = st;
    }
    return best;
  }

  serverNow(): number {
    return Date.now() + this.clockOffset;
  }

  /** Call from a user gesture: retry playback of every incoming voice stream. */
  resumeAudio(): void {
    this.audioBlocked = false;
    for (const p of this.peers.values()) p.play();
    this.emit();
  }

  /** Per-device connection report for Settings → Connection check. */
  async diagnostics(): Promise<
    { name: string; state: string; route: string; inBytes: number; outBytes: number; level: number; playing: boolean; tracks: number }[]
  > {
    const out = [];
    for (const [pid, p] of this.peers) {
      let inBytes = 0;
      let outBytes = 0;
      let level = 0;
      (await p.pc.getStats()).forEach((r) => {
        if (r.type === 'inbound-rtp' && r.kind === 'audio') {
          inBytes += r.bytesReceived ?? 0;
          level = Math.max(level, r.audioLevel ?? 0);
        }
        if (r.type === 'outbound-rtp' && r.kind === 'audio') outBytes += r.bytesSent ?? 0;
      });
      out.push({
        name: this.members.find((m) => m.id === this.presence.get(pid))?.name ?? '(left)',
        state: p.pc.connectionState,
        route: await routeOf(p.pc),
        inBytes,
        outBytes,
        level,
        playing: p.audios.some((a) => !a.paused),
        tracks: p.audios.length,
      });
    }
    return out;
  }

  // ------------------------------------------------------------ test/debug hooks

  /** Inbound audio bytes per teammate name (sum over their devices). Used by the Playwright tests. */
  async inboundBytes(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const [pid, p] of this.peers) {
      const name = this.members.find((m) => m.id === this.presence.get(pid))?.name ?? pid;
      let bytes = 0;
      (await p.pc.getStats()).forEach((r) => {
        if (r.type === 'inbound-rtp' && r.kind === 'audio') bytes += r.bytesReceived ?? 0;
      });
      out[name] = (out[name] ?? 0) + bytes;
    }
    return out;
  }

  async routes(): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const [pid, p] of this.peers) out[this.members.find((m) => m.id === this.presence.get(pid))?.name ?? pid] = await routeOf(p.pc);
    return out;
  }

  snapshot() {
    return {
      conn: this.conn,
      me: this.self()?.name ?? null,
      peers: [...this.presence].map(([pid, mid]) => ({
        pid,
        name: this.members.find((m) => m.id === mid)?.name ?? '?',
        state: this.peers.get(pid)?.pc.connectionState ?? 'none',
        sending: this.peers.get(pid)?.sending ?? false,
      })),
      incoming: [...this.incoming.values()].map((i) => this.members.find((m) => m.id === i.from)?.name),
      talking: this.talking,
    };
  }
}

function rtcConfig(ice: RTCIceServerLike[]): RTCConfiguration {
  // Diagnostics: localStorage['talky.forceRelay'] = 'true' sends all media through TURN.
  const relay = load('forceRelay', false);
  return { iceServers: ice as RTCIceServer[], bundlePolicy: 'max-bundle', iceTransportPolicy: relay ? 'relay' : 'all' };
}

/** How the media path of a connection is routed: direct (host/srflx) or via TURN relay. */
export async function routeOf(pc: RTCPeerConnection): Promise<'direct' | 'relay' | 'unknown'> {
  const stats = await pc.getStats();
  let route: 'direct' | 'relay' | 'unknown' = 'unknown';
  stats.forEach((r) => {
    if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') {
      const local = stats.get(r.localCandidateId);
      const remote = stats.get(r.remoteCandidateId);
      route = local?.candidateType === 'relay' || remote?.candidateType === 'relay' ? 'relay' : 'direct';
    }
  });
  return route;
}

function randomPid(): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(b, (x) => x.toString(36).padStart(2, '0')).join('').slice(0, 20);
}
