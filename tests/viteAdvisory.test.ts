// Fails when a lockfile resolves a Vite release with the dev-server RCE.
//
// GHSA-p4f5-76q4-ffq7 (CVE-2026-140097), exploited since 2026-12-10: unescaped IDs in the
// `__vite-browser-external:` and `__vite-optional-peer-dep:` virtual modules let one request read
// files and run code in a network-reachable dev server, and `bun run dev` starts one with
// Vite. Fixed in vite 6.4.6, 7.3.8, 8.1.7, 8.2.5, 8.3.7 and vite-plus 1.5.1. Vite 4 and 5 get no fix.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const LOCKFILES = ['bun.lock'];

function isAffected(pkg: 'vite' | 'vite-plus', version: string): boolean {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  if (!m) throw new Error(`unreadable ${pkg} version "${version}"`);
  const [major, minor, patch] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const below = (fixMinor: number, fixPatch: number) =>
    minor < fixMinor || (minor === fixMinor && patch < fixPatch);
  if (pkg === 'vite-plus') return major < 1 || (major === 1 && below(5, 1));
  switch (major) {
    case 6:
      return below(4, 6);
    case 7:
      return below(3, 8);
    case 8:
      return minor <= 1
        ? below(1, 7)
        : minor === 2
          ? below(2, 5)
          : minor === 3
            ? below(3, 7)
            : false;
    default:
      return major < 6;
  }
}

// Every vite and vite-plus release a text bun.lock resolves, as "pkg@version".
const resolved = (text: string) =>
  [...text.matchAll(/:\s*\[\s*"(vite|vite-plus)@(\d[^"]*)"/g)].map(([, pkg, version]) => ({
    pkg: pkg as 'vite' | 'vite-plus',
    version,
  }));

describe('GHSA-p4f5-76q4-ffq7', () => {
  test("the advisory's fixed releases are the boundary", () => {
    expect(
      [
        ['7.3.7', true],
        ['7.3.8', false],
        ['6.4.5', true],
        ['6.4.6', false],
        ['8.3.6', true],
        ['8.3.7', false],
        ['5.4.21', true],
        ['8.4.0', false],
      ].map(([v]) => isAffected('vite', v as string))
    ).toEqual([true, false, true, false, true, false, true, false]);
  });

  for (const file of LOCKFILES) {
    test(`${file} resolves no affected vite or vite-plus`, () => {
      const bad = resolved(readFileSync(join(ROOT, file), 'utf8')).filter(({ pkg, version }) =>
        isAffected(pkg, version)
      );
      expect(bad.map(({ pkg, version }) => `${pkg}@${version}`)).toEqual([]);
    });
  }
});
