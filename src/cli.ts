#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkFreshness, FreshgateError } from "./check.js";
import { formatReport, type OutputFormat } from "./format.js";

const HELP = `freshgate - block dependencies published too recently

Usage
  npx freshgate [options]

Options
  --days <n>          Minimum age in days a version must have (default: 3)
  --allow <pattern>   Exempt packages, e.g. --allow "@myorg/*" (repeatable, comma-separated)
  --direct-only       Only check dependencies listed in package.json
  --lockfile <path>   Lockfile to check (default: auto-detect)
  --registry <url>    Registry URL (default: from .npmrc)
  --format <type>     pretty | json | github (default: pretty)
  --warn              Report violations but exit 0
  --no-cache          Do not use the on-disk publish-time cache
  --cwd <dir>         Project directory (default: current directory)
  -h, --help          Show this help
  -v, --version       Show version

Config
  Options can also be set in freshgate.config.json or a "freshgate" key in
  package.json: { "minAgeDays": 7, "allow": ["@myorg/*"], "directOnly": false }

Exit codes
  0  all packages pass   1  violations found   2  error`;

interface FileConfig {
  minAgeDays?: number;
  allow?: string[];
  directOnly?: boolean;
  lockfile?: string;
  registry?: string;
  format?: OutputFormat;
  warnOnly?: boolean;
}

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

function loadConfig(cwd: string): FileConfig {
  const file = readJson(resolve(cwd, "freshgate.config.json"));
  if (file) return file as FileConfig;
  const fromPkg = readJson(resolve(cwd, "package.json"))?.freshgate;
  return fromPkg && typeof fromPkg === "object" ? (fromPkg as FileConfig) : {};
}

function packageVersion(): string {
  const pkg = readJson(fileURLToPath(new URL("../package.json", import.meta.url)));
  return String(pkg?.version ?? "unknown");
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      days: { type: "string" },
      allow: { type: "string", multiple: true },
      "direct-only": { type: "boolean" },
      lockfile: { type: "string" },
      registry: { type: "string" },
      format: { type: "string" },
      warn: { type: "boolean" },
      "no-cache": { type: "boolean" },
      cwd: { type: "string" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    strict: true,
  });

  if (values.help) {
    console.log(HELP);
    return 0;
  }
  if (values.version) {
    console.log(packageVersion());
    return 0;
  }

  const cwd = resolve(values.cwd ?? process.cwd());
  const config = loadConfig(cwd);

  const days = values.days !== undefined ? Number(values.days) : config.minAgeDays;
  if (values.days !== undefined && !Number.isFinite(days)) throw new FreshgateError(`--days must be a number`);

  const allow = values.allow ? values.allow.flatMap((a) => a.split(",")).map((a) => a.trim()).filter(Boolean) : config.allow;
  const format = (values.format ?? config.format ?? "pretty") as OutputFormat;
  if (!["pretty", "json", "github"].includes(format)) throw new FreshgateError(`--format must be pretty, json or github`);
  const warnOnly = values.warn ?? config.warnOnly ?? false;

  const report = await checkFreshness({
    cwd,
    minAgeDays: days,
    allow,
    directOnly: values["direct-only"] ?? config.directOnly,
    lockfile: values.lockfile ?? config.lockfile,
    registry: values.registry ?? config.registry,
    cache: !values["no-cache"],
  });

  const color = format === "pretty" && process.stdout.isTTY === true && !process.env.NO_COLOR;
  console.log(formatReport(report, format, color));
  return report.violations.length > 0 && !warnOnly ? 1 : 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`freshgate: ${message}`);
    process.exitCode = 2;
  },
);
