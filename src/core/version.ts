// Turns the version in package.json (the one source, also used by Tauri and the packages) into the
// form people read: "1.0.0-beta.2" is shown as "1.0 beta 2", "1.0.0" as "1.0", "1.0.1" as "1.0.1".

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

/** The version as people read it. A string that is not a version is returned unchanged. */
export function displayVersion(version: string): string {
  const match = SEMVER.exec(version);
  if (!match) return version;
  const [, major, minor, patch, pre] = match;
  const base = patch === '0' ? `${major}.${minor}` : `${major}.${minor}.${patch}`;
  // "beta.2" becomes "beta 2"; a pre-release without a number ("beta") is kept as it is
  return pre ? `${base} ${pre.replace(/\.(\d+)$/, ' $1')}` : base;
}

/** True for a version with a pre-release part, such as "1.0.0-beta.1". */
export function isPreRelease(version: string): boolean {
  return SEMVER.exec(version)?.[4] !== undefined;
}
