import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export function defaultCacheFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.FRESHGATE_CACHE_DIR) return join(env.FRESHGATE_CACHE_DIR, "publish-times.json");
  const base = env.XDG_CACHE_HOME ?? join(homedir(), ".cache");
  return join(base, "freshgate", "publish-times.json");
}

/**
 * Publish times never change for a given registry + name + version,
 * so they can be cached forever.
 */
export class PublishTimeCache {
  private entries: Record<string, string> = {};
  private dirty = false;

  constructor(private readonly file: string = defaultCacheFile()) {
    try {
      this.entries = JSON.parse(readFileSync(file, "utf8")) as Record<string, string>;
    } catch {
      this.entries = {};
    }
  }

  get(key: string): string | undefined {
    return this.entries[key];
  }

  set(key: string, publishedAt: string): void {
    this.entries[key] = publishedAt;
    this.dirty = true;
  }

  save(): void {
    if (!this.dirty) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(this.entries));
      this.dirty = false;
    } catch {
      // cache is an optimisation; never fail the check because of it
    }
  }
}
