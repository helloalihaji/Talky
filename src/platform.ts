export const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isPhone = isIOS || /Android|Mobile/i.test(navigator.userAgent) || matchMedia('(pointer: coarse)').matches;
export const isStandalone =
  ['standalone', 'window-controls-overlay', 'minimal-ui', 'fullscreen'].some((m) => matchMedia(`(display-mode: ${m})`).matches) ||
  (navigator as unknown as { standalone?: boolean }).standalone === true;
export const isAndroid = /Android/i.test(navigator.userAgent);
export const isIPad = /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const isMacSafari = !isIOS && /Macintosh/.test(navigator.userAgent) && /Version\/[\d.]+ Safari/.test(navigator.userAgent) && !/Chrome|Chromium|Edg\//.test(navigator.userAgent);
/** Desktop Firefox can't install web apps at all. */
export const cannotInstall = /Firefox\//.test(navigator.userAgent) && !isAndroid && !isIOS;

/** A short buzz on phones that support it (Android); silently nothing elsewhere. */
export function haptic(pattern: number | number[]): void {
  try {
    navigator.vibrate?.(pattern);
  } catch {
    /* not allowed here */
  }
}

// ---- Screen Wake Lock ("Keep screen on")
let lock: WakeLockSentinel | null = null;
let wanted = false;
export const wakeLockSupported = 'wakeLock' in navigator;

export async function setKeepAwake(on: boolean): Promise<boolean> {
  wanted = on;
  try {
    if (on) lock = await navigator.wakeLock.request('screen');
    else {
      await lock?.release();
      lock = null;
    }
    return true;
  } catch {
    // Some browsers only allow it after a tap: try again on the next one (and whenever Talky comes back to the front).
    if (on && navigator.wakeLock) {
      window.addEventListener(
        'pointerdown',
        () => {
          if (wanted && !lock) void navigator.wakeLock.request('screen').then((l) => (lock = l)).catch(() => {});
        },
        { once: true, capture: true },
      );
    } else wanted = false;
    return false;
  }
}
document.addEventListener('visibilitychange', () => {
  // The browser drops the lock when the page is hidden; take it again when we come back.
  if (wanted && document.visibilityState === 'visible') void navigator.wakeLock?.request('screen').then((l) => (lock = l)).catch(() => {});
});

// ---- Install prompt (Chrome/Edge/Android)
interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}
let deferred: BeforeInstallPromptEvent | null = null;
const installListeners = new Set<() => void>();
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e as BeforeInstallPromptEvent;
  installListeners.forEach((f) => f());
});
export function canInstall(): boolean {
  return deferred !== null;
}
export function onInstallable(f: () => void): () => void {
  installListeners.add(f);
  return () => installListeners.delete(f);
}
export async function promptInstall(): Promise<void> {
  if (!deferred) return;
  await deferred.prompt();
  deferred = null;
}

// ---- Built-in browsers of chat/social apps (Telegram, Zalo, Instagram…)
// They can't install web apps or show notifications, so Talky first sends people to their real browser.
const IN_APP: [RegExp, string][] = [
  [/Telegram/i, 'Telegram'],
  [/Zalo/i, 'Zalo'],
  [/Instagram/i, 'Instagram'],
  [/FBAN|FBAV|FB_IAB|FBIOS/i, 'Facebook'],
  [/Messenger/i, 'Messenger'],
  [/Line\//i, 'LINE'],
  [/MicroMessenger/i, 'WeChat'],
  [/musical_ly|BytedanceWebview|TikTok/i, 'TikTok'],
  [/Twitter/i, 'X'],
  [/LinkedInApp/i, 'LinkedIn'],
  [/Snapchat/i, 'Snapchat'],
  [/WhatsApp/i, 'WhatsApp'],
  [/KAKAOTALK/i, 'KakaoTalk'],
  [/GSA\//i, 'the Google app'],
];

/** Name of the app whose built-in browser we're in ('' = an unnamed app), or null in a real browser. */
export function inAppBrowser(): string | null {
  if (isStandalone) return null;
  const ua = navigator.userAgent;
  for (const [re, name] of IN_APP) if (re.test(ua)) return name;
  if (isAndroid && /; wv\)/.test(ua)) return ''; // Android WebView
  if (isIOS && !/Safari\//.test(ua)) return ''; // iOS WKWebView (Safari and other real browsers say "Safari/")
  return null;
}
