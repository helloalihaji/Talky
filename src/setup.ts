// Required onboarding: Talky must be installed as an app and allowed to send notifications.
// Browsers never let a site do either by itself, so this checks the state and guides people through it.
import { act } from './api';
import { canInstall, cannotInstall, isAndroid, isIOS, isMacSafari, isStandalone } from './platform';
export { isIOS };
import { load } from './storage';

export type InstallState = 'done' | 'prompt' | 'manual' | 'unsupported';
export type NotifyState = 'done' | 'ask' | 'finish' | 'denied' | 'needs-install' | 'unsupported' | 'off';

export interface SetupStatus {
  install: InstallState;
  notify: NotifyState;
  complete: boolean;
}

let vapidKey: string | null | undefined;
async function vapid(): Promise<string | null> {
  if (vapidKey !== undefined) return vapidKey;
  try {
    vapidKey = ((await (await fetch('/api/health', { cache: 'no-store' })).json()) as { vapid?: string | null }).vapid ?? null;
  } catch {
    return null; // offline: don't cache, try again next time
  }
  return vapidKey;
}

/** Automated tests run in throwaway "e2e-…" channels; they skip this gate unless a test turns it on. */
function isTestChannel(): boolean {
  return Boolean(load<string | null>('team', null)?.startsWith('e2e-'));
}

function bypassed(): boolean {
  return isTestChannel() && !load('testSetup', false);
}

function installed(): boolean {
  // Headless test browsers can't be "installed"; tests in throwaway channels may pretend.
  return isStandalone || (isTestChannel() && load('testStandalone', false));
}

async function subscription(): Promise<PushSubscription | null> {
  if (!('serviceWorker' in navigator)) return null;
  // Never hang the setup screen if the service worker can't start (e.g. a private window).
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 5000));
  const reg = await Promise.race([navigator.serviceWorker.ready, timeout]);
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function checkSetup(): Promise<SetupStatus> {
  if (bypassed()) return { install: 'done', notify: 'done', complete: true };
  const install: InstallState = installed() ? 'done' : cannotInstall ? 'unsupported' : canInstall() ? 'prompt' : 'manual';

  let notify: NotifyState;
  const key = await vapid();
  if (!key) notify = 'off'; // the server has no notifications configured: nothing to ask for
  else if (isIOS && install !== 'done') notify = 'needs-install'; // Apple only allows it for Home Screen apps
  else if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) notify = 'unsupported';
  else if (Notification.permission === 'denied') notify = 'denied';
  else if (Notification.permission === 'default') notify = 'ask';
  else notify = (await subscription()) ? 'done' : 'finish';

  // Some devices can't do web notifications at all (e.g. iPhones that can't update to iOS 16.4): once Talky is installed
  // there's nothing more they can do, so they go straight in rather than being stuck on a screen they can't get past.
  return { install, notify, complete: install === 'done' && (notify === 'done' || notify === 'off' || notify === 'unsupported') };
}

/** Must run from a tap. Asks for permission, subscribes, and registers the device with the team. */
export async function enableNotifications(): Promise<void> {
  const key = await vapid();
  if (!key) return;
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw new Error(perm === 'denied' ? 'Notifications are blocked. Follow the steps below to allow them.' : 'Please tap "Allow" when your browser asks.');
  const reg = await navigator.serviceWorker.ready;
  const raw = atob(key.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((key.length + 3) % 4));
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) }));
  await act({ type: 'push-subscribe', sub: sub.toJSON() as never });
}

/** Make sure the server still has this device's subscription (it drops expired ones). Safe to call on every launch. */
export async function refreshSubscription(): Promise<void> {
  try {
    if (bypassed() || !('Notification' in window) || Notification.permission !== 'granted') return;
    const sub = await subscription();
    if (sub) await act({ type: 'push-subscribe', sub: sub.toJSON() as never });
  } catch {
    /* best effort */
  }
}

/** Which step comes first: on iPhone the Home Screen (Apple requires it for notifications); elsewhere the one-tap notifications. */
export function stepOrder(): ('install' | 'notify')[] {
  return isIOS ? ['install', 'notify'] : ['notify', 'install'];
}

/** A link that reopens Talky in the phone's real browser, keeping an invite code if there is one. */
export function realBrowserLinks(): { href: string | null; url: string } {
  // The in-app screen shows before the join screen has stored the invite, so read it from the address too.
  const invite = new URL(location.href).searchParams.get('invite') ?? load<string | null>('invite', null);
  const url = `${location.origin}/${invite ? `?invite=${encodeURIComponent(invite)}` : ''}`;
  if (isIOS) return { url, href: `x-safari-${url}` }; // iOS 17+: opens Safari from in-app browsers
  if (isAndroid) {
    const u = new URL(url);
    return {
      url,
      href: `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(url)};end`,
    };
  }
  return { url, href: null };
}

/** Short, platform-specific instructions. */
export const help = {
  install(): string[] {
    if (isIOS)
      return ['Tap the Share button (the square with an arrow) in Safari.', 'Choose "Add to Home Screen", then "Add".', 'Open Talky from the new icon on your Home Screen.'];
    if (isMacSafari) return ['In the Safari menu bar choose File → "Add to Dock…".', 'Click "Add", then open Talky from your Dock.'];
    if (isAndroid) return ['Tap the ⋮ menu in Chrome.', 'Choose "Install app" (or "Add to Home screen").', 'Open Talky from your home screen.'];
    return [
      'Click the install icon (⊕ or a small screen with an arrow) at the right end of the address bar.',
      'No icon? Open the browser menu ⋮ → "Cast, save and share" → "Install page as app". In Edge: ⋯ → Apps → "Install this site as an app".',
      'Talky opens in its own window. Continue there.',
    ];
  },
  unblock(): string[] {
    if (isIOS) return ['Open the iPhone Settings app → Notifications → Talky.', 'Turn on "Allow Notifications".'];
    if (isMacSafari) return ['Safari menu → Settings → Websites → Notifications.', 'Set Talky to "Allow".'];
    if (isAndroid) return ['Long-press the Talky icon → App info → Notifications.', 'Turn notifications on.'];
    return [
      'Click the 🔒 icon at the left of the address bar. In the Talky app window: ⋮ menu → "App info".',
      'Set Notifications to "Allow".',
      'On a Mac, also allow your browser in System Settings → Notifications.',
    ];
  },
};
