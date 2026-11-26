import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { checkFreshness, FreshgateError } from "./check.js";
import { formatReport, type OutputFormat } from "./format.js";

declare const __VERSION__: string;
const VERSION = typeof __VERSION__ !== "undefined" ? __VERSION__ : "dev";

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

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  color: boolean;
}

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

const defaultIO: CliIO = {
  stdout: (text) => console.log(text),
  stderr: (text) => console.error(text),
  color: process.stdout.isTTY === true && !process.env.NO_COLOR,
};

/** Run the CLI and return the exit code. */
export async function runCli(argv: string[], io: CliIO = defaultIO): Promise<number> {
  try {
    const { values } = parseArgs({
      args: argv,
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
      io.stdout(HELP);
      return 0;
    }
    if (values.version) {
      io.stdout(VERSION);
      return 0;
    }

    const cwd = resolve(values.cwd ?? process.cwd());
    const config = loadConfig(cwd);

    const days = values.days !== undefined ? Number(values.days) : config.minAgeDays;
    if (values.days !== undefined && !Number.isFinite(days)) throw new FreshgateError("--days must be a number");

    const allow = values.allow
      ? values.allow.flatMap((a) => a.split(",")).map((a) => a.trim()).filter(Boolean)
      : config.allow;
    const format = (values.format ?? config.format ?? "pretty") as OutputFormat;
    if (!["pretty", "json", "github"].includes(format)) throw new FreshgateError("--format must be pretty, json or github");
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

    io.stdout(formatReport(report, format, format === "pretty" && io.color));
    return report.violations.length > 0 && !warnOnly ? 1 : 0;
  } catch (error) {
    io.stderr(`freshgate: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }
}
