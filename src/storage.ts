// Small, failure-tolerant localStorage helpers (private mode can throw).
export function load<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`talky.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  try {
    if (value === undefined || value === null) localStorage.removeItem(`talky.${key}`);
    else localStorage.setItem(`talky.${key}`, JSON.stringify(value));
  } catch {
    /* ignore */
  }
}

/**
 * Optional isolated channel for automated tests (localStorage "talky.team" = "e2e-xxxx").
 * Real users never set it, so they always use the one team of this deployment.
 */
export function teamQuery(prefix: '?' | '&' = '?'): string {
  const team = load<string | null>('team', null);
  return team && /^e2e-[a-z0-9]{4,16}$/.test(team) ? `${prefix}team=${team}` : '';
}
