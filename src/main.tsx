import { render } from 'preact';
import { App } from './app';
import './styles.css';

const root = document.getElementById('app')!;
root.textContent = ''; // drop the "Loading…" placeholder (render() does not replace existing children)
render(<App />, root);

// Endless animations (talking glow, live bars, button pulse) pause while Talky is hidden (MOTION.md step 8).
const markHidden = () => document.documentElement.toggleAttribute('data-hidden', document.hidden);
document.addEventListener('visibilitychange', markHidden);
markHidden();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker', e));
  });
}
