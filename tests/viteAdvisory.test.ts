// Fails when a lockfile resolves a Vite release with the dev-server RCE.
//
// GHSA-p4f5-76q4-ffq7 (CVE-2026-140097), exploited since 2026-12-10: unescaped IDs in the
// `__vite-browser-external:` and `__vite-optional-peer-dep:` virtual modules let one request read
// files and run code in a network-reachable dev server, and `bun run dev` starts one. Fixed in
// vite 6.4.6, 7.3.8, 8.1.7, 8.2.5, 8.3.7 and vite-plus 1.5.1. Vite 4 and 5 get no fix.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const LOCKFILES = ['bun.lock'];
type Pkg = 'vite' | 'vite-plus';

// The first clean release of the version's line, or null when the whole line is affected.
function fixedFloor(pkg: Pkg, version: string): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) throw new Error(`unreadable ${pkg} version "${version}"`);
  const [major, minor] = [Number(m[1]), Number(m[2])];
  const lineStart = `${major}.${minor}.0`;
  if (pkg === 'vite-plus') {
    if (major < 1 || (major === 1 && minor < 5)) return null;
    return major === 1 && minor === 5 ? '1.5.1' : lineStart;
  }
  if (major < 6 || (major === 6 && minor < 4) || (major === 7 && minor < 3)) return null;
  const fixes: Record<string, string> = {
    '6.4': '6.4.6',
    '7.3': '7.3.8',
    '8.0': '8.1.7',
    '8.1': '8.1.7',
    '8.2': '8.2.5',
    '8.3': '8.3.7',
  };
  return fixes[`${major}.${minor}`] ?? lineStart;
}

// SemVer order, so a prerelease of a fixed release (7.3.8-beta.0) is still affected.
function isAffected(pkg: Pkg, version: string): boolean {
  const floor = fixedFloor(pkg, version);
  return floor === null || Bun.semver.order(version, floor) < 0;
}

// Every vite and vite-plus release a text bun.lock resolves. A broken file throws.
function resolved(text: string): Array<{ pkg: Pkg; version: string }> {
  const doc = Bun.JSONC.parse(text) as { packages?: Record<string, unknown[]> };
  if (!doc.packages) throw new Error('bun.lock has no packages table');
  return Object.values(doc.packages).flatMap((entry) => {
    const m = /^(vite|vite-plus)@(.+)$/.exec(String(entry[0]));
    return m ? [{ pkg: m[1] as Pkg, version: m[2] as string }] : [];
  });
}

describe('GHSA-p4f5-76q4-ffq7', () => {
  test("the advisory's fixed releases are the boundary", () => {
    const cases: Array<[Pkg, string, boolean]> = [
      ['vite', '5.4.21', true],
      ['vite', '6.4.5', true],
      ['vite', '6.4.6', false],
      ['vite', '7.3.7', true],
      ['vite', '7.3.8-beta.0', true],
      ['vite', '7.3.8', false],
      ['vite', '8.1.6', true],
      ['vite', '8.1.7', false],
      ['vite', '8.2.4', true],
      ['vite', '8.3.6', true],
      ['vite', '8.3.7', false],
      ['vite', '8.4.0', false],
      ['vite-plus', '1.5.0', true],
      ['vite-plus', '1.5.1', false],
    ];
    expect(cases.filter(([pkg, version, want]) => isAffected(pkg, version) !== want)).toEqual([]);
  });

  test('a vite that is not a release number fails instead of passing', () => {
    expect(() => isAffected('vite', 'https://example.com/vite.tgz')).toThrow(/unreadable/);
  });

  for (const file of LOCKFILES) {
    test(`${file} resolves vite, and no affected vite or vite-plus`, () => {
      const found = resolved(readFileSync(join(ROOT, file), 'utf8'));
      expect(found.some(({ pkg }) => pkg === 'vite')).toBe(true);
      expect(
        found
          .filter(({ pkg, version }) => isAffected(pkg, version))
          .map(({ pkg, version }) => `${pkg}@${version}`)
      ).toEqual([]);
    });
  }
});
