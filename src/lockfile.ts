import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import type { LockedPackage, LockfileType } from "./types.js";

const CANDIDATES: Array<[string, LockfileType]> = [
  ["package-lock.json", "npm"],
  ["npm-shrinkwrap.json", "npm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lock", "bun"],
];

/** Versions served by a registry look like semver. git/file/link/workspace specs do not. */
const isRegistryVersion = (v: string): boolean => /^\d+\.\d+\.\d+/.test(v);

export function detectLockfile(cwd: string): { path: string; type: LockfileType } | undefined {
  for (const [file, type] of CANDIDATES) {
    const path = join(cwd, file);
    if (existsSync(path)) return { path, type };
  }
  return undefined;
}

export function lockfileTypeFromPath(path: string): LockfileType {
  const file = basename(path);
  if (file === "pnpm-lock.yaml") return "pnpm";
  if (file === "yarn.lock") return "yarn";
  if (file === "bun.lock") return "bun";
  return "npm";
}

export function parseLockfile(content: string, type: LockfileType): LockedPackage[] {
  const parsed =
    type === "npm" ? parseNpm(content)
    : type === "pnpm" ? parsePnpm(content)
    : type === "yarn" ? parseYarn(content)
    : parseBun(content);

  const unique = new Map<string, LockedPackage>();
  for (const pkg of parsed) unique.set(`${pkg.name}@${pkg.version}`, pkg);
  return [...unique.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- npm (package-lock.json / npm-shrinkwrap.json) ----------

function parseNpm(content: string): LockedPackage[] {
  const lock = JSON.parse(content) as {
    packages?: Record<string, { name?: string; version?: string; resolved?: string; link?: boolean }>;
    dependencies?: Record<string, NpmV1Dep>;
  };
  const out: LockedPackage[] = [];

  if (lock.packages) {
    // lockfileVersion 2 and 3
    for (const [key, entry] of Object.entries(lock.packages)) {
      if (!key || entry.link || !entry.version) continue;
      const idx = key.lastIndexOf("node_modules/");
      if (idx === -1) continue; // workspace folder, not an installed package
      if (entry.resolved && !/^https?:/.test(entry.resolved)) continue; // git/file
      if (!isRegistryVersion(entry.version)) continue;
      out.push({ name: entry.name ?? key.slice(idx + "node_modules/".length), version: entry.version });
    }
  } else if (lock.dependencies) {
    // lockfileVersion 1
    walkNpmV1(lock.dependencies, out);
  }
  return out;
}

interface NpmV1Dep {
  version?: string;
  dependencies?: Record<string, NpmV1Dep>;
}

function walkNpmV1(deps: Record<string, NpmV1Dep>, out: LockedPackage[]): void {
  for (const [key, dep] of Object.entries(deps)) {
    let name = key;
    let version = dep.version ?? "";
    if (version.startsWith("npm:")) {
      // alias: "npm:real-name@1.2.3"
      const spec = version.slice(4);
      const at = spec.lastIndexOf("@");
      name = spec.slice(0, at);
      version = spec.slice(at + 1);
    }
    if (isRegistryVersion(version)) out.push({ name, version });
    if (dep.dependencies) walkNpmV1(dep.dependencies, out);
  }
}

// ---------- pnpm (pnpm-lock.yaml v5 - v9) ----------

function parsePnpm(content: string): LockedPackage[] {
  const lines = content.split(/\r?\n/);
  const versionLine = lines.find((l) => l.startsWith("lockfileVersion:"));
  const major = Number(/(\d+)/.exec(versionLine ?? "")?.[1] ?? "9");
  const out: LockedPackage[] = [];
  let inPackages = false;

  for (const line of lines) {
    if (/^\S/.test(line)) {
      inPackages = /^packages:\s*$/.test(line);
      continue;
    }
    if (!inPackages) continue;
    const match = /^ {2}(\S.*?):\s*$/.exec(line);
    if (!match?.[1]) continue;

    const key = match[1].replace(/^['"]|['"]$/g, "").replace(/^\//, "");
    const pkg = major < 6 ? splitPnpmV5Key(key) : splitPnpmKey(key);
    if (pkg && isRegistryVersion(pkg.version)) out.push(pkg);
  }
  return out;
}

/** v6+: "name@1.0.0" or "@scope/name@1.0.0(peer@1.0.0)" */
function splitPnpmKey(key: string): LockedPackage | undefined {
  const clean = key.replace(/\(.*$/, "");
  const at = clean.lastIndexOf("@");
  if (at <= 0) return undefined;
  return { name: clean.slice(0, at), version: clean.slice(at + 1) };
}

/** v5: "name/1.0.0" or "@scope/name/1.0.0_peer@1.0.0" */
function splitPnpmV5Key(key: string): LockedPackage | undefined {
  const match = /^((?:@[^/]+\/)?[^/@]+)\/(\d[^_/(]*)/.exec(key);
  if (!match?.[1] || !match[2]) return undefined;
  return { name: match[1], version: match[2] };
}

// ---------- yarn (classic v1 and berry v2+) ----------

function parseYarn(content: string): LockedPackage[] {
  const out: LockedPackage[] = [];
  const blocks = content.split(/\r?\n(?=\S)/);

  for (const block of blocks) {
    const lines = block.split(/\r?\n/);
    const header = lines[0]?.trimEnd() ?? "";
    if (!header.endsWith(":") || header.startsWith("#") || header.startsWith("__metadata")) continue;
    const body = lines.slice(1).join("\n");

    // berry: resolution: "name@npm:1.2.3"
    const resolution = /^\s+resolution:\s+"?(.+?)"?\s*$/m.exec(body)?.[1];
    if (resolution) {
      const i = resolution.indexOf("@npm:", 1);
      if (i === -1) continue; // workspace:, patch:, git, etc.
      const version = resolution.slice(i + 5);
      if (isRegistryVersion(version)) out.push({ name: resolution.slice(0, i), version });
      continue;
    }

    // classic
    const version = /^\s+version:?\s+"?([^"\s]+)"?/m.exec(body)?.[1];
    if (!version || !isRegistryVersion(version)) continue;
    const resolved = /^\s+resolved\s+"?([^"\s]+)"?/m.exec(body)?.[1];
    if (resolved && !/^https?:\/\/.+\/-\//.test(resolved)) continue; // git/file tarballs

    const spec = (header.slice(0, -1).split(",")[0] ?? "").trim().replace(/^"|"$/g, "");
    const at = spec.indexOf("@", 1);
    if (at === -1) continue;
    let name = spec.slice(0, at);
    const range = spec.slice(at + 1);
    if (range.startsWith("npm:")) {
      const real = range.slice(4);
      const realAt = real.lastIndexOf("@");
      name = realAt > 0 ? real.slice(0, realAt) : real;
    }
    out.push({ name, version });
  }
  return out;
}

// ---------- bun (bun.lock, text format) ----------

function parseBun(content: string): LockedPackage[] {
  // bun.lock is JSON with trailing commas.
  const json = JSON.parse(content.replace(/,(\s*[}\]])/g, "$1")) as { packages?: Record<string, unknown> };
  const out: LockedPackage[] = [];
  for (const value of Object.values(json.packages ?? {})) {
    if (!Array.isArray(value) || typeof value[0] !== "string") continue;
    const spec = value[0];
    const at = spec.lastIndexOf("@");
    if (at <= 0) continue;
    const version = spec.slice(at + 1);
    if (isRegistryVersion(version)) out.push({ name: spec.slice(0, at), version });
  }
  return out;
}
