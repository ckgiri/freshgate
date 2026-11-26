export type LockfileType = "npm" | "pnpm" | "yarn" | "bun";

export interface LockedPackage {
  name: string;
  version: string;
}

export interface FreshgateOptions {
  /** Project directory. Default: process.cwd() */
  cwd?: string;
  /** Minimum age (in days) a version must have. Default: 3 */
  minAgeDays?: number;
  /** Package names or globs exempt from the check, e.g. "@myorg/*". */
  allow?: string[];
  /** Only check dependencies listed in package.json. Default: false */
  directOnly?: boolean;
  /** Path to the lockfile. Default: auto-detected. */
  lockfile?: string;
  /** Registry URL. Default: from .npmrc, else https://registry.npmjs.org/ */
  registry?: string;
  /** Use the on-disk publish-time cache. Default: true */
  cache?: boolean;
  /** Override the cache file location. */
  cacheFile?: string;
  /** Parallel registry requests. Default: 8 */
  concurrency?: number;
  /** Clock override (for tests). */
  now?: Date;
  /** fetch implementation override (for tests). */
  fetch?: typeof fetch;
}

export interface Violation {
  name: string;
  version: string;
  /** True if listed in package.json. */
  direct: boolean;
  /** ISO timestamp from the registry. */
  publishedAt: string;
  ageDays: number;
  /** Newest version in the same major that passes the cooldown. */
  suggestion?: string;
}

export interface Skipped {
  name: string;
  version: string;
  reason: string;
}

export interface Report {
  lockfile: string;
  lockfileType: LockfileType;
  minAgeDays: number;
  /** Packages whose publish time was verified. */
  checked: number;
  /** Packages exempted by the allowlist. */
  allowed: number;
  skipped: Skipped[];
  violations: Violation[];
}
