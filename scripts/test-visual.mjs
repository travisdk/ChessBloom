// Visual-only changes: typecheck, then screenshots of the named screens only.
// Usage: pnpm test:visual 06-learn-wikibooks 07-tactics-puzzle   (names as in docs/screenshots, without .png)
import { spawnSync } from 'node:child_process';

const screens = process.argv.slice(2);
if (screens.length === 0) {
  console.error('Name the screens to shoot, e.g.: pnpm test:visual 06-learn-wikibooks');
  process.exit(1);
}

const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env } });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

run('pnpm', ['typecheck']);
// SHOTS limits which screenshots are saved; the spec's flow still runs through its steps.
run('npx', ['playwright', 'test', 'tests/e2e/screenshots.spec.ts'], { SHOTS: screens.join(',') });
