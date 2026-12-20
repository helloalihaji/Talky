// Creates .secrets.local (git-ignored) with fresh production secrets, without printing them.
// Usage: node scripts/gen-secrets.mjs [--rotate-passcode] [--rotate-admin-code] [--subject https://your.app]
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { webcrypto as crypto } from 'node:crypto';

const FILE = '.secrets.local';
const args = process.argv.slice(2);
const cur = existsSync(FILE)
  ? Object.fromEntries(readFileSync(FILE, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
  : {};

const b64url = (b) => Buffer.from(b).toString('base64url');
const WORDS = 'amber anchor apple arrow aspen basil beacon birch bison bloom breeze brook canyon cedar cherry cliff clover comet coral cotton crane delta dune ember falcon fern fjord flint forest frost garnet ginger glacier harbor hazel heron honey indigo island jade jasmine juniper kettle lagoon lemon lilac lotus maple marble meadow mesa mint monsoon nectar north oasis ocean olive onyx orbit orchid otter pebble pepper pine planet plum prairie quartz quill rain raven reef river robin saffron sage sierra silver sparrow spruce storm summit sunset thistle tiger timber topaz tulip tundra velvet violet walnut willow winter zephyr'.split(' ');
const rnd = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
const passcode = () => `${WORDS[rnd(WORDS.length)]}-${WORDS[rnd(WORDS.length)]}-${WORDS[rnd(WORDS.length)]}-${String(rnd(10000)).padStart(4, '0')}`;

const out = { ...cur };
if (!out.TEAM_PASSCODE || args.includes('--rotate-passcode')) out.TEAM_PASSCODE = passcode();
if (!out.ADMIN_CODE || args.includes('--rotate-admin-code')) out.ADMIN_CODE = `admin-${passcode()}`;
if (!out.SESSION_SECRET) out.SESSION_SECRET = b64url(crypto.getRandomValues(new Uint8Array(32)));
if (!out.VAPID_PRIVATE_KEY) {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  out.VAPID_PRIVATE_KEY = (await crypto.subtle.exportKey('jwk', kp.privateKey)).d;
  out.VAPID_PUBLIC_KEY = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey)));
}
const i = args.indexOf('--subject');
if (i >= 0) out.VAPID_SUBJECT = args[i + 1];

writeFileSync(FILE, Object.entries(out).map(([k, v]) => `${k}=${v}`).join('\n') + '\n', { mode: 0o600 });
console.log(`${FILE} has: ${Object.keys(out).join(', ')}`);
