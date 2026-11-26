import { afterAll, beforeAll, expect, test } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkFreshness, formatReport, type FreshgateOptions } from "../src/index.js";
import { runCli } from "../src/run.js";

const NOW = new Date("2026-11-26T12:00:00Z");
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString();

// Fake registry metadata: package -> version -> publish time
const PACKUMENTS: Record<string, Record<string, string>> = {
  "old-pkg": { "1.0.0": daysAgo(400) },
  "fresh-pkg": { "2.0.0": daysAgo(30), "2.1.0": daysAgo(10), "2.2.0": daysAgo(0.5), "3.0.0-beta.1": daysAgo(20) },
  "fresh-major": { "1.9.0": daysAgo(100), "2.0.0": daysAgo(1) },
  "@myorg/internal": { "1.0.0": daysAgo(0.1) },
};

let server: Server;
let registry: string;
let requests = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    requests++;
    const name = decodeURIComponent((req.url ?? "/").slice(1));
    const times = PACKUMENTS[name];
    if (!times) {
      res.writeHead(404).end("{}");
      return;
    }
    const versions = Object.fromEntries(Object.keys(times).map((v) => [v, {}]));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name, versions, time: { created: daysAgo(500), ...times } }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});

afterAll(() => {
  server.close();
});

function project(deps: Array<[string, string]>, direct: string[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), "freshgate-"));
  const packages: Record<string, unknown> = { "": { name: "app" } };
  for (const [name, version] of deps) packages[`node_modules/${name}`] = { version };
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "app", dependencies: Object.fromEntries(direct.map((n) => [n, "*"])) }),
  );
  return dir;
}

const run = (dir: string, extra: FreshgateOptions = {}) =>
  checkFreshness({ cwd: dir, registry, cache: false, now: NOW, ...extra });

test("flags packages newer than the cooldown and suggests an older version", async () => {
  const dir = project([["old-pkg", "1.0.0"], ["fresh-pkg", "2.2.0"]], ["fresh-pkg"]);
  const report = await run(dir);
  expect(report.checked).toBe(2);
  expect(report.violations).toHaveLength(1);
  const v = report.violations[0]!;
  expect(v).toMatchObject({ name: "fresh-pkg", version: "2.2.0", direct: true, suggestion: "2.1.0" });
  expect(v.ageDays).toBeGreaterThan(0.4);
  expect(v.ageDays).toBeLessThan(0.6);
  rmSync(dir, { recursive: true });
});

test("respects minAgeDays", async () => {
  const dir = project([["fresh-pkg", "2.1.0"]]);
  expect((await run(dir, { minAgeDays: 3 })).violations).toHaveLength(0);
  const strict = await run(dir, { minAgeDays: 14 });
  expect(strict.violations).toHaveLength(1);
  expect(strict.violations[0]!.suggestion).toBe("2.0.0");
  rmSync(dir, { recursive: true });
});

test("no suggestion when only an older major exists", async () => {
  const dir = project([["fresh-major", "2.0.0"]]);
  const report = await run(dir);
  expect(report.violations[0]!.suggestion).toBeUndefined();
  rmSync(dir, { recursive: true });
});

test("allowlist with scope glob", async () => {
  const dir = project([["@myorg/internal", "1.0.0"], ["old-pkg", "1.0.0"]]);
  const report = await run(dir, { allow: ["@myorg/*"] });
  expect(report.allowed).toBe(1);
  expect(report.violations).toHaveLength(0);
  rmSync(dir, { recursive: true });
});

test("directOnly ignores transitive dependencies", async () => {
  const dir = project([["fresh-pkg", "2.2.0"], ["old-pkg", "1.0.0"]], ["old-pkg"]);
  const report = await run(dir, { directOnly: true });
  expect(report.checked).toBe(1);
  expect(report.violations).toHaveLength(0);
  rmSync(dir, { recursive: true });
});

test("unknown packages are reported as skipped, not as passing", async () => {
  const dir = project([["does-not-exist", "1.0.0"]]);
  const report = await run(dir);
  expect(report.checked).toBe(0);
  expect(report.skipped).toEqual([{ name: "does-not-exist", version: "1.0.0", reason: "not found in registry" }]);
  rmSync(dir, { recursive: true });
});

test("cache avoids repeat registry requests", async () => {
  const dir = project([["old-pkg", "1.0.0"]]);
  const cacheFile = join(dir, "cache.json");
  await run(dir, { cache: true, cacheFile });
  const before = requests;
  await run(dir, { cache: true, cacheFile });
  expect(requests).toBe(before);
  rmSync(dir, { recursive: true });
});

test("throws a clear error when no lockfile exists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freshgate-"));
  await expect(run(dir)).rejects.toThrow(/No lockfile found/);
  rmSync(dir, { recursive: true });
});

test("formats: pretty, json and github", async () => {
  const dir = project([["fresh-pkg", "2.2.0"]]);
  const report = await run(dir);
  expect(formatReport(report, "pretty")).toMatch(/fresh-pkg@2\.2\.0.*published 12h ago/);
  expect(JSON.parse(formatReport(report, "json")).violations).toHaveLength(1);
  expect(formatReport(report, "github")).toMatch(/^::error title=freshgate::fresh-pkg@2\.2\.0/m);
  rmSync(dir, { recursive: true });
});

async function cli(args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await runCli(args, {
    stdout: (t) => (stdout += `${t}\n`),
    stderr: (t) => (stderr += `${t}\n`),
    color: false,
  });
  return { code, stdout, stderr };
}

test("CLI exit codes: 1 on violations, 0 with --warn, 0 when clean, 2 on error", async () => {
  const dirty = project([["fresh-pkg", "2.2.0"]]);
  const clean = project([["old-pkg", "1.0.0"]]);
  const empty = mkdtempSync(join(tmpdir(), "freshgate-"));
  const base = ["--registry", registry, "--no-cache", "--cwd"];

  expect((await cli([...base, dirty])).code).toBe(1);
  expect((await cli([...base, dirty, "--warn"])).code).toBe(0);
  expect((await cli([...base, clean])).code).toBe(0);
  const failed = await cli([...base, empty]);
  expect(failed.code).toBe(2);
  expect(failed.stderr).toMatch(/No lockfile found/);
  expect((await cli(["--bogus"])).code).toBe(2);

  for (const d of [dirty, clean, empty]) rmSync(d, { recursive: true });
});

test("CLI reads config from package.json", async () => {
  const dir = project([["fresh-pkg", "2.1.0"]]);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", freshgate: { minAgeDays: 30 } }));
  const result = await cli(["--registry", registry, "--no-cache", "--format", "json", "--cwd", dir]);
  const report = JSON.parse(result.stdout);
  expect(report.minAgeDays).toBe(30);
  expect(report.violations).toHaveLength(1);
  rmSync(dir, { recursive: true });
});
