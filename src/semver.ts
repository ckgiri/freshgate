import type { Packument } from "./registry.js";

const STABLE = /^(\d+)\.(\d+)\.(\d+)$/;

function parts(version: string): [number, number, number] | undefined {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

export function compareVersions(a: string, b: string): number {
  const pa = parts(a) ?? [0, 0, 0];
  const pb = parts(b) ?? [0, 0, 0];
  for (let i = 0; i < 3; i++) {
    const diff = pa[i]! - pb[i]!;
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Newest stable version in the same major that was published before the cutoff. */
export function suggestVersion(packument: Packument, current: string, cutoffMs: number): string | undefined {
  const major = parts(current)?.[0];
  if (major === undefined) return undefined;

  let best: string | undefined;
  for (const version of packument.versions) {
    if (!STABLE.test(version) || parts(version)?.[0] !== major) continue;
    const published = packument.time[version];
    if (!published || Date.parse(published) > cutoffMs) continue;
    if (!best || compareVersions(version, best) > 0) best = version;
  }
  return best;
}
