/** In-memory TTL cache. Nothing about the student is written to disk. */
export class TtlCache {
  private readonly entries = new Map<string, { expires: number; value: Promise<unknown> }>();

  constructor(private readonly now: () => number = Date.now) {}

  async get<T>(key: string, ttlMs: number, load: () => Promise<T>, refresh = false): Promise<T> {
    const hit = this.entries.get(key);
    if (!refresh && hit && hit.expires > this.now()) return hit.value as Promise<T>;
    const value = load();
    const entry = { expires: this.now() + ttlMs, value: value as Promise<unknown> };
    this.entries.set(key, entry);
    // Drop a failed load, but never a newer entry that replaced it meanwhile.
    value.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    return value;
  }

  clearPrefix(prefix: string): void {
    for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.entries.delete(key);
  }
}

export const TTL = {
  siteInfo: 30 * 60_000,
  courses: 30 * 60_000,
  contents: 10 * 60_000,
  assignments: 10 * 60_000,
  deadlines: 5 * 60_000,
  grades: 5 * 60_000,
} as const;
