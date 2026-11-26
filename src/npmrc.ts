import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_REGISTRY = "https://registry.npmjs.org/";

export interface NpmrcConfig {
  registry: string;
  /** "@scope" -> registry URL */
  scopes: Record<string, string>;
  /** "//host/path/" -> auth token */
  tokens: Record<string, string>;
}

export const withSlash = (url: string): string => (url.endsWith("/") ? url : `${url}/`);

/** Parse .npmrc text into key/value pairs, expanding ${ENV_VAR}. */
export function parseNpmrc(text: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const entries: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    const value = line
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "")
      .replace(/\$\{([^}]+)\}/g, (_, name: string) => env[name] ?? "");
    entries[key] = value;
  }
  return entries;
}

/** Load ~/.npmrc then ./.npmrc (project wins), plus npm_config_registry. */
export function loadNpmrc(cwd: string, env: NodeJS.ProcessEnv = process.env): NpmrcConfig {
  const entries: Record<string, string> = {};
  for (const file of [join(homedir(), ".npmrc"), join(cwd, ".npmrc")]) {
    try {
      Object.assign(entries, parseNpmrc(readFileSync(file, "utf8"), env));
    } catch {
      // file missing or unreadable: ignore
    }
  }

  const config: NpmrcConfig = {
    registry: withSlash(env.npm_config_registry ?? env.NPM_CONFIG_REGISTRY ?? entries.registry ?? DEFAULT_REGISTRY),
    scopes: {},
    tokens: {},
  };
  for (const [key, value] of Object.entries(entries)) {
    const scope = /^(@[^:]+):registry$/.exec(key)?.[1];
    if (scope) config.scopes[scope] = withSlash(value);
    const tokenPrefix = /^(\/\/.+):_authToken$/.exec(key)?.[1];
    if (tokenPrefix && value) config.tokens[withSlash(tokenPrefix)] = value;
  }
  return config;
}
