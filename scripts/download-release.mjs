// Fetches the packages from the latest successful "Build packages" run on main into dist/release,
// checks them against SHA256SUMS and only then replaces what was there. Needs gh, logged in.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ARTIFACT = 'chessbloom-packages';
const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
const release = join(dist, 'release');

const gh = (args) => execFileSync('gh', args, { cwd: root, encoding: 'utf8', stdio: ['inherit', 'pipe', 'inherit'] });

function verify(dir) {
  const listed = new Map();
  for (const line of readFileSync(join(dir, 'SHA256SUMS'), 'utf8').split('\n').filter(Boolean)) {
    const match = /^([0-9a-f]{64}) [ *]([^/\\]+)$/.exec(line);
    if (!match) throw new Error(`Unreadable line in SHA256SUMS: ${line}`);
    listed.set(match[2], match[1]);
  }
  const files = readdirSync(dir).filter((name) => name !== 'SHA256SUMS');
  if (files.length === 0 || files.length !== listed.size) throw new Error('The files and SHA256SUMS do not match');
  for (const name of files) {
    const sum = createHash('sha256').update(readFileSync(join(dir, name))).digest('hex');
    if (sum !== listed.get(name)) throw new Error(`Wrong checksum: ${name}`);
  }
  return files;
}

const [run] = JSON.parse(gh(['run', 'list', '--workflow', 'build.yml', '--branch', 'main', '--status', 'success', '--limit', '1', '--json', 'databaseId,headSha,url']));
if (!run) throw new Error('There is no successful "Build packages" run on main');
console.log(`Fetching from ${run.url} (commit ${run.headSha.slice(0, 7)})`);

mkdirSync(dist, { recursive: true });
const incoming = mkdtempSync(join(dist, '.release-'));
try {
  gh(['run', 'download', String(run.databaseId), '--name', ARTIFACT, '--dir', incoming]);
  const files = verify(incoming);
  // GitHub artifacts do not keep the executable bit, and an AppImage is started directly
  for (const name of files.filter((n) => n.endsWith('.AppImage'))) chmodSync(join(incoming, name), 0o755);
  rmSync(release, { recursive: true, force: true });
  renameSync(incoming, release);
  for (const name of files) console.log(`${(statSync(join(release, name)).size / 1e6).toFixed(1).padStart(7)} MB  dist/release/${name}`);
  console.log('Checksums are correct.');
} finally {
  if (existsSync(incoming)) rmSync(incoming, { recursive: true, force: true });
}
