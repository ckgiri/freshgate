import { withSlash, type NpmrcConfig } from "./npmrc.js";

export interface Packument {
  /** version -> ISO publish time (plus "created" / "modified") */
  time: Record<string, string>;
  /** versions that still exist (not unpublished) */
  versions: string[];
}

export function registryUrlFor(name: string, config: NpmrcConfig, override?: string): string {
  if (override) return withSlash(override);
  const scope = name.startsWith("@") ? name.split("/")[0] : undefined;
  return (scope && config.scopes[scope]) || config.registry;
}

/** Find the token whose "//host/path/" prefix best matches the registry URL. */
export function authTokenFor(registryUrl: string, config: NpmrcConfig): string | undefined {
  const target = registryUrl.replace(/^https?:/, "");
  let best: [string, string] | undefined;
  for (const [prefix, token] of Object.entries(config.tokens)) {
    if (target.startsWith(prefix) && (!best || prefix.length > best[0].length)) best = [prefix, token];
  }
  return best?.[1];
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Fetch registry metadata for a package. Returns null if the package does not exist. */
export async function fetchPackument(
  name: string,
  registry: string,
  token: string | undefined,
  fetchImpl: typeof fetch,
): Promise<Packument | null> {
  const url = registry + name.replace("/", "%2f");
  const headers: Record<string, string> = { accept: "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;

  for (let attempt = 1; ; attempt++) {
    const res = await fetchImpl(url, { headers });
    if (res.status === 404) return null;
    if (res.ok) {
      const body = (await res.json()) as { time?: Record<string, string>; versions?: Record<string, unknown> };
      return { time: body.time ?? {}, versions: Object.keys(body.versions ?? {}) };
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= 3) throw new Error(`registry responded ${res.status}`);
    await sleep(500 * attempt);
  }
}
