import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PublishTimeCache } from "./cache.js";
import { detectLockfile, lockfileTypeFromPath, parseLockfile } from "./lockfile.js";
import { loadNpmrc } from "./npmrc.js";
import { authTokenFor, fetchPackument, registryUrlFor, type Packument } from "./registry.js";
import { suggestVersion } from "./semver.js";
import type { FreshgateOptions, Report, Skipped, Violation } from "./types.js";

const DAY_MS = 24 * 60 * 60 * 1000;

export class FreshgateError extends Error {}

/** Check every locked dependency against the cooldown. */
export async function checkFreshness(options: FreshgateOptions = {}): Promise<Report> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const minAgeDays = options.minAgeDays ?? 3;
  if (!Number.isFinite(minAgeDays) || minAgeDays < 0) {
    throw new FreshgateError(`minAgeDays must be a number >= 0 (got ${options.minAgeDays})`);
  }
  const now = (options.now ?? new Date()).getTime();
  const cutoff = now - minAgeDays * DAY_MS;

  const lockfile = options.lockfile
    ? { path: resolve(cwd, options.lockfile), type: lockfileTypeFromPath(options.lockfile) }
    : detectLockfile(cwd);
  if (!lockfile) {
    throw new FreshgateError(
      `No lockfile found in ${cwd}. Supported: package-lock.json, npm-shrinkwrap.json, pnpm-lock.yaml, yarn.lock, bun.lock`,
    );
  }

  let content: string;
  try {
    content = readFileSync(lockfile.path, "utf8");
  } catch {
    throw new FreshgateError(`Cannot read lockfile ${lockfile.path}`);
  }

  const direct = readDirectDependencies(cwd);
  const allowPatterns = (options.allow ?? []).map(globToRegExp);
  const isAllowed = (name: string) => allowPatterns.some((re) => re.test(name));

  const all = parseLockfile(content, lockfile.type).map((pkg) => ({ ...pkg, direct: direct.has(pkg.name) }));
  const scoped = options.directOnly ? all.filter((pkg) => pkg.direct) : all;
  const deps = scoped.filter((pkg) => !isAllowed(pkg.name));
  const allowed = scoped.length - deps.length;

  const npmrc = loadNpmrc(cwd);
  const cache = options.cache === false ? undefined : new PublishTimeCache(options.cacheFile);
  const fetchImpl = options.fetch ?? globalThis.fetch;

  // One metadata request per package name, shared across versions.
  const packuments = new Map<string, Promise<Packument | null>>();
  const getPackument = (name: string, registry: string) => {
    const key = registry + name;
    let pending = packuments.get(key);
    if (!pending) {
      pending = fetchPackument(name, registry, authTokenFor(registry, npmrc), fetchImpl);
      packuments.set(key, pending);
    }
    return pending;
  };

  const violations: Violation[] = [];
  const skipped: Skipped[] = [];

  await runPool(deps, options.concurrency ?? 8, async (dep) => {
    const registry = registryUrlFor(dep.name, npmrc, options.registry);
    const cacheKey = `${registry}${dep.name}@${dep.version}`;
    try {
      let publishedAt = cache?.get(cacheKey);
      let packument: Packument | null | undefined;

      if (!publishedAt) {
        packument = await getPackument(dep.name, registry);
        if (!packument) {
          skipped.push({ ...pick(dep), reason: "not found in registry" });
          return;
        }
        publishedAt = packument.time[dep.version];
        if (!publishedAt) {
          skipped.push({ ...pick(dep), reason: "no publish time in registry metadata" });
          return;
        }
        cache?.set(cacheKey, publishedAt);
      }

      const publishedMs = Date.parse(publishedAt);
      if (publishedMs > cutoff) {
        packument ??= await getPackument(dep.name, registry);
        violations.push({
          ...pick(dep),
          direct: dep.direct,
          publishedAt,
          ageDays: Math.max(0, (now - publishedMs) / DAY_MS),
          suggestion: packument ? suggestVersion(packument, dep.version, cutoff) : undefined,
        });
      }
    } catch (error) {
      skipped.push({ ...pick(dep), reason: error instanceof Error ? error.message : String(error) });
    }
  });

  cache?.save();
  violations.sort((a, b) => a.ageDays - b.ageDays || a.name.localeCompare(b.name));
  skipped.sort((a, b) => a.name.localeCompare(b.name));

  return {
    lockfile: lockfile.path,
    lockfileType: lockfile.type,
    minAgeDays,
    checked: deps.length - skipped.length,
    allowed,
    skipped,
    violations,
  };
}

const pick = (dep: { name: string; version: string }) => ({ name: dep.name, version: dep.version });

function readDirectDependencies(cwd: string): Set<string> {
  const names = new Set<string>();
  try {
    const pkg = JSON.parse(readFileSync(resolve(cwd, "package.json"), "utf8")) as Record<string, unknown>;
    for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
      const deps = pkg[field];
      if (!deps || typeof deps !== "object") continue;
      for (const [name, spec] of Object.entries(deps as Record<string, string>)) {
        names.add(name);
        // alias "foo": "npm:real-name@^1"
        if (typeof spec === "string" && spec.startsWith("npm:")) {
          const real = spec.slice(4);
          const at = real.lastIndexOf("@");
          names.add(at > 0 ? real.slice(0, at) : real);
        }
      }
    }
  } catch {
    // no package.json: everything counts as transitive
  }
  return names;
}

export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

async function runPool<T>(items: T[], size: number, worker: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(size, items.length)) }, async () => {
    while (next < items.length) {
      const item = items[next++]!;
      await worker(item);
    }
  });
  await Promise.all(runners);
}
