import { basename } from "node:path";
import type { Report } from "./types.js";

export type OutputFormat = "pretty" | "json" | "github";

export function formatAge(days: number): string {
  if (days < 1) return `${Math.max(1, Math.round(days * 24))}h`;
  return `${days.toFixed(1)} days`;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function formatReport(report: Report, format: OutputFormat = "pretty", color = false): string {
  if (format === "json") return JSON.stringify(report, null, 2);
  if (format === "github") return formatGithub(report);
  return formatPretty(report, color);
}

function formatPretty(report: Report, color: boolean): string {
  const paint = (code: number) => (text: string) => (color ? `\x1b[${code}m${text}\x1b[0m` : text);
  const red = paint(31);
  const green = paint(32);
  const yellow = paint(33);
  const dim = paint(2);
  const bold = paint(1);

  const days = plural(report.minAgeDays, "day");
  const lines: string[] = [];
  const allowedNote = report.allowed ? `, ${report.allowed} allowed` : "";
  lines.push(dim(`freshgate · ${basename(report.lockfile)} · cooldown ${days} · ${plural(report.checked, "package")} checked${allowedNote}`));
  lines.push("");

  if (report.violations.length === 0) {
    lines.push(green(`✔ All checked packages are older than ${days}.`));
  } else {
    lines.push(red(bold(`✖ ${plural(report.violations.length, "package")} published less than ${days} ago:`)));
    lines.push("");
    const width = Math.max(...report.violations.map((v) => `${v.name}@${v.version}`.length));
    for (const v of report.violations) {
      const id = `${v.name}@${v.version}`.padEnd(width);
      const kind = v.direct ? "direct    " : "transitive";
      lines.push(`  ${bold(id)}  ${dim(kind)}  published ${formatAge(v.ageDays)} ago`);
      lines.push(
        v.suggestion
          ? `  ${" ".repeat(width)}  ${green(`→ older version: ${v.name}@${v.suggestion}`)}`
          : `  ${" ".repeat(width)}  ${dim("→ no older version in this major")}`,
      );
    }
    lines.push("");
    lines.push(
      dim("Wait until they pass the cooldown, pin the suggested versions, or exempt trusted packages with --allow <name>."),
    );
  }

  if (report.skipped.length > 0) {
    lines.push("");
    lines.push(yellow(`⚠ ${plural(report.skipped.length, "package")} could not be checked:`));
    for (const s of report.skipped) lines.push(`  ${s.name}@${s.version}  ${dim(s.reason)}`);
  }
  return lines.join("\n");
}

function formatGithub(report: Report): string {
  const escape = (s: string) => s.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const lines: string[] = [];
  for (const v of report.violations) {
    const hint = v.suggestion ? ` Older version: ${v.name}@${v.suggestion}.` : "";
    lines.push(
      `::error title=freshgate::${escape(
        `${v.name}@${v.version} was published ${formatAge(v.ageDays)} ago (cooldown ${report.minAgeDays} days).${hint}`,
      )}`,
    );
  }
  for (const s of report.skipped) {
    lines.push(`::warning title=freshgate::${escape(`${s.name}@${s.version} could not be checked: ${s.reason}`)}`);
  }
  lines.push(
    report.violations.length === 0
      ? `freshgate: all ${report.checked} packages are older than ${report.minAgeDays} days.`
      : `freshgate: ${report.violations.length} of ${report.checked} packages are newer than ${report.minAgeDays} days.`,
  );
  return lines.join("\n");
}
