import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkFreshness, formatReport } from "../dist/index.js";

const NOW = new Date("2026-11-26T12:00:00Z");
const daysAgo = (d) => new Date(NOW.getTime() - d * 86_400_000).toISOString();
const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "cli.js");

// Fake registry metadata
const PACKUMENTS = {
  "old-pkg": { "1.0.0": daysAgo(400) },
  "fresh-pkg": { "2.0.0": daysAgo(30), "2.1.0": daysAgo(10), "2.2.0": daysAgo(0.5), "3.0.0-beta.1": daysAgo(20) },
  "fresh-major": { "1.9.0": daysAgo(100), "2.0.0": daysAgo(1) },
  "@myorg/internal": { "1.0.0": daysAgo(0.1) },
};

let server;
let registry;
let requests = 0;

before(async () => {
  server = createServer((req, res) => {
    requests++;
    const name = decodeURIComponent(req.url.slice(1));
    const times = PACKUMENTS[name];
    if (!times) {
      res.writeHead(404).end("{}");
      return;
    }
    const versions = Object.fromEntries(Object.keys(times).map((v) => [v, {}]));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ name, versions, time: { created: daysAgo(500), ...times } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  registry = `http://127.0.0.1:${server.address().port}/`;
});

after(() => server.close());

function project(deps, direct = []) {
  const dir = mkdtempSync(join(tmpdir(), "freshgate-"));
  const packages = { "": { name: "app" } };
  for (const [name, version] of deps) packages[`node_modules/${name}`] = { version };
  writeFileSync(join(dir, "package-lock.json"), JSON.stringify({ lockfileVersion: 3, packages }));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", dependencies: Object.fromEntries(direct.map((n) => [n, "*"])) }));
  return dir;
}

const run = (dir, extra = {}) => checkFreshness({ cwd: dir, registry, cache: false, now: NOW, ...extra });

test("flags packages newer than the cooldown and suggests an older version", async () => {
  const dir = project([["old-pkg", "1.0.0"], ["fresh-pkg", "2.2.0"]], ["fresh-pkg"]);
  const report = await run(dir);
  assert.equal(report.checked, 2);
  assert.equal(report.violations.length, 1);
  const [v] = report.violations;
  assert.equal(v.name, "fresh-pkg");
  assert.equal(v.version, "2.2.0");
  assert.equal(v.direct, true);
  assert.equal(v.suggestion, "2.1.0"); // newest stable 2.x older than 3 days
  assert.ok(v.ageDays > 0.4 && v.ageDays < 0.6);
  rmSync(dir, { recursive: true });
});

test("respects minAgeDays", async () => {
  const dir = project([["fresh-pkg", "2.1.0"]]);
  assert.equal((await run(dir, { minAgeDays: 3 })).violations.length, 0);
  const strict = await run(dir, { minAgeDays: 14 });
  assert.equal(strict.violations.length, 1);
  assert.equal(strict.violations[0].suggestion, "2.0.0");
  rmSync(dir, { recursive: true });
});

test("no suggestion when only an older major exists", async () => {
  const dir = project([["fresh-major", "2.0.0"]]);
  const report = await run(dir);
  assert.equal(report.violations[0].suggestion, undefined);
  rmSync(dir, { recursive: true });
});

test("allowlist with scope glob", async () => {
  const dir = project([["@myorg/internal", "1.0.0"], ["old-pkg", "1.0.0"]]);
  const report = await run(dir, { allow: ["@myorg/*"] });
  assert.equal(report.allowed, 1);
  assert.equal(report.violations.length, 0);
  rmSync(dir, { recursive: true });
});

test("directOnly ignores transitive dependencies", async () => {
  const dir = project([["fresh-pkg", "2.2.0"], ["old-pkg", "1.0.0"]], ["old-pkg"]);
  const report = await run(dir, { directOnly: true });
  assert.equal(report.checked, 1);
  assert.equal(report.violations.length, 0);
  rmSync(dir, { recursive: true });
});

test("unknown packages are reported as skipped, not as passing", async () => {
  const dir = project([["does-not-exist", "1.0.0"]]);
  const report = await run(dir);
  assert.equal(report.checked, 0);
  assert.deepEqual(report.skipped, [{ name: "does-not-exist", version: "1.0.0", reason: "not found in registry" }]);
  rmSync(dir, { recursive: true });
});

test("cache avoids repeat registry requests", async () => {
  const dir = project([["old-pkg", "1.0.0"]]);
  const cacheFile = join(dir, "cache.json");
  await run(dir, { cache: true, cacheFile });
  const before = requests;
  await run(dir, { cache: true, cacheFile });
  assert.equal(requests, before);
  rmSync(dir, { recursive: true });
});

test("throws a clear error when no lockfile exists", async () => {
  const dir = mkdtempSync(join(tmpdir(), "freshgate-"));
  await assert.rejects(run(dir), /No lockfile found/);
  rmSync(dir, { recursive: true });
});

test("formats: pretty, json and github", async () => {
  const dir = project([["fresh-pkg", "2.2.0"]]);
  const report = await run(dir);
  assert.match(formatReport(report, "pretty"), /fresh-pkg@2\.2\.0.*published 12h ago/);
  assert.equal(JSON.parse(formatReport(report, "json")).violations.length, 1);
  assert.match(formatReport(report, "github"), /^::error title=freshgate::fresh-pkg@2\.2\.0/m);
  rmSync(dir, { recursive: true });
});

function cli(args, cwd) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { cwd }, (error, stdout, stderr) =>
      resolve({ code: error ? error.code : 0, stdout, stderr }),
    );
  });
}

test("CLI exit codes: 1 on violations, 0 with --warn, 0 when clean, 2 on error", async () => {
  const dirty = project([["fresh-pkg", "2.2.0"]]);
  const clean = project([["old-pkg", "1.0.0"]]);
  const empty = mkdtempSync(join(tmpdir(), "freshgate-"));
  const base = ["--registry", registry, "--no-cache"];

  assert.equal((await cli(base, dirty)).code, 1);
  assert.equal((await cli([...base, "--warn"], dirty)).code, 0);
  assert.equal((await cli(base, clean)).code, 0);
  const failed = await cli(base, empty);
  assert.equal(failed.code, 2);
  assert.match(failed.stderr, /No lockfile found/);

  for (const d of [dirty, clean, empty]) rmSync(d, { recursive: true });
});

test("CLI reads config from package.json", async () => {
  const dir = project([["fresh-pkg", "2.1.0"]]);
  writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "app", freshgate: { minAgeDays: 30 } }));
  const result = await cli(["--registry", registry, "--no-cache", "--format", "json"], dir);
  const report = JSON.parse(result.stdout);
  assert.equal(report.minAgeDays, 30);
  assert.equal(report.violations.length, 1);
  rmSync(dir, { recursive: true });
});
