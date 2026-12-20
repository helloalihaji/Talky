// Uploads every KEY=VALUE in .secrets.local to the deployed Worker (wrangler secret bulk), via stdin.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
const env = Object.fromEntries(
  readFileSync('.secrets.local', 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
);
const r = spawnSync('npx', ['wrangler', 'secret', 'bulk'], { input: JSON.stringify(env), stdio: ['pipe', 'inherit', 'inherit'] });
process.exit(r.status ?? 1);
