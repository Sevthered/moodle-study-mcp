/** In-memory TTL cache. Nothing about the student is written to disk. */
export class TtlCache {
  private readonly entries = new Map<string, { expires: number; value: Promise<unknown> }>();

  constructor(
    private readonly now: () => number = Date.now,
    /** Oldest entries are dropped past this many (e.g. read_file texts, up to ~4 MB each). */
    private readonly maxEntries = Infinity,
  ) {}

  async get<T>(key: string, ttlMs: number, load: () => Promise<T>, refresh = false): Promise<T> {
    const hit = this.entries.get(key);
    if (!refresh && hit && hit.expires > this.now()) return hit.value as Promise<T>;
    this.prune();
    const value = load();
    const entry = { expires: this.now() + ttlMs, value: value as Promise<unknown> };
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > this.maxEntries) this.entries.delete(this.entries.keys().next().value!);
    // Drop a failed load, but never a newer entry that replaced it meanwhile.
    value.catch(() => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    });
    return value;
  }

  /** Drops expired entries so a long-running session does not grow (deadline keys change every minute). */
  private prune(): void {
    const now = this.now();
    for (const [key, entry] of this.entries) if (entry.expires <= now) this.entries.delete(key);
  }

  /** A live entry's value, without loading one. */
  peek<T>(key: string): Promise<T> | undefined {
    const hit = this.entries.get(key);
    return hit && hit.expires > this.now() ? (hit.value as Promise<T>) : undefined;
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
