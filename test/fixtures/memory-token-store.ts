import type { Site } from '../../src/config/sites.js';
import type { TokenStore } from '../../src/auth/token-store.js';

/** Stands in for the OS keychain in tests. */
export class MemoryTokenStore implements TokenStore {
  readonly items = new Map<string, string>();

  async get(site: Site) {
    const token = this.items.get(site.wwwroot);
    return token ? { token, source: 'keychain' as const } : null;
  }
  async set(site: Site, token: string) {
    this.items.set(site.wwwroot, token);
  }
  async delete(site: Site) {
    return this.items.delete(site.wwwroot);
  }
}
