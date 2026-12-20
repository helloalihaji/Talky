const s = { fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' } as const;

export const Logo = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
    <path d="M12 4v16M8 8v8M16 8v8M4 11v2M20 11v2" />
  </svg>
);
export const Mic = () => (
  <svg viewBox="0 0 24 24" {...s} aria-hidden="true">
    <rect x="9" y="2" width="6" height="12" rx="3" />
    <path d="M5 11a7 7 0 0 0 14 0M12 18v4" />
  </svg>
);
export const MicOff = () => (
  <svg viewBox="0 0 24 24" {...s} aria-hidden="true">
    <path d="M2 2l20 20M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V5a3 3 0 0 0-5.7-1.3M17.6 15.6A7 7 0 0 1 5 11M19 11a7 7 0 0 1-.2 1.6M12 18v4" />
  </svg>
);
export const Gear = () => (
  <svg viewBox="0 0 24 24" {...s} aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </svg>
);
export const People = () => (
  <svg viewBox="0 0 24 24" {...s} aria-hidden="true">
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3 19c.6-3 3-4.8 6-4.8s5.4 1.8 6 4.8" />
    <circle cx="17" cy="9" r="2.5" />
    <path d="M16.5 14.3c2.4.2 4 1.8 4.5 4.2" />
  </svg>
);
export const Power = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true">
    <path d="M12 3v8" />
    <path d="M6.3 7.3a8 8 0 1 0 11.4 0" />
  </svg>
);
export const Close = () => (
  <svg viewBox="0 0 24 24" {...s} aria-hidden="true">
    <path d="M6 6l12 12M18 6L6 18" />
  </svg>
);
