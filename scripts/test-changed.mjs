// While working on behaviour: typecheck, then the unit tests related to the changed files.
import { execSync, spawnSync } from 'node:child_process';

const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

run('pnpm', ['typecheck']);

const changed = execSync('git diff --name-only HEAD && git ls-files --others --exclude-standard', { encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(ts|tsx)$/.test(f) && !f.startsWith('tests/e2e/'));

if (changed.length === 0) {
  console.log('No changed TypeScript files; no unit tests to run.');
  process.exit(0);
}
run('npx', ['vitest', 'related', '--run', ...changed]);
