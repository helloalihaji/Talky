// Detects a newer deployed build so people don't keep running an old cached copy.
// The app shell is served stale-while-revalidate, so without this a fix only arrives on the second open.

function scriptOf(html: string): string | null {
  return html.match(/\/assets\/index-[\w-]+\.js/)?.[0] ?? null;
}

const current = (() => {
  const el = document.querySelector<HTMLScriptElement>('script[type=module][src*="/assets/"]');
  return el ? new URL(el.src).pathname : null;
})();

export async function newerVersionAvailable(): Promise<boolean> {
  if (!current) return false; // dev server
  try {
    const res = await fetch('/', { cache: 'no-store' });
    const latest = scriptOf(await res.text());
    return Boolean(latest && latest !== current);
  } catch {
    return false;
  }
}

export async function applyUpdate(): Promise<void> {
  try {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('talky-v')).map((k) => caches.open(k).then((c) => c.delete('/'))));
  } catch {
    /* ignore */
  }
  location.reload();
}
