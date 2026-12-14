import { describe, expect, it } from 'vitest';
import { displayVersion, isPreRelease } from '../../src/core/version';

describe('displayVersion', () => {
  it('shows a pre-release as "1.0 beta 1" and "1.0 beta 2"', () => {
    expect(displayVersion('1.0.0-beta.1')).toBe('1.0 beta 1');
    expect(displayVersion('1.0.0-beta.2')).toBe('1.0 beta 2');
  });

  it('leaves the patch number out when it is 0', () => {
    expect(displayVersion('1.0.0')).toBe('1.0');
    expect(displayVersion('2.7.0')).toBe('2.7');
  });

  it('keeps a patch number that is not 0', () => {
    expect(displayVersion('1.0.1')).toBe('1.0.1');
    expect(displayVersion('1.0.1-rc.1')).toBe('1.0.1 rc 1');
  });

  it('keeps a pre-release label without a number as it is', () => {
    expect(displayVersion('1.0.0-beta')).toBe('1.0 beta');
  });

  it('ignores build metadata', () => {
    expect(displayVersion('1.0.0-beta.3+build.7')).toBe('1.0 beta 3');
  });

  it('returns anything that is not a version unchanged', () => {
    expect(displayVersion('dev')).toBe('dev');
    expect(displayVersion('1.0')).toBe('1.0');
  });
});

describe('isPreRelease', () => {
  it('is true only when the version has a pre-release part', () => {
    expect(isPreRelease('1.0.0-beta.1')).toBe(true);
    expect(isPreRelease('1.0.0')).toBe(false);
    expect(isPreRelease('1.0.0+build.1')).toBe(false);
    expect(isPreRelease('dev')).toBe(false);
  });
});
