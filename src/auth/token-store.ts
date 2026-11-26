import type { Site } from '../config/sites.js';

const SERVICE = 'moodle-study-mcp';

export type TokenSource = 'env' | 'keychain';

export class KeychainUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      `The OS credential store is not available (${(cause as Error)?.message ?? cause}). ` +
        'moodle-study-mcp never falls back to a plaintext file. Set MOODLE_TOKEN in the client config instead.',
    );
    this.name = 'KeychainUnavailableError';
  }
}

/** Per-site env var name: MOODLE_TOKEN_2026_27 for alias "2026-27". */
export function envVarFor(alias: string): string {
  return `MOODLE_TOKEN_${alias.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}

export interface TokenStore {
  get(site: Site, siteCount: number): Promise<{ token: string; source: TokenSource } | null>;
  set(site: Site, token: string): Promise<void>;
  delete(site: Site): Promise<boolean>;
}

type Keyring = typeof import('@napi-rs/keyring');

/**
 * Read order: per-site env var, then MOODLE_TOKEN (only when one site is configured), then the
 * OS keychain (one item per wwwroot). Never args, never a file.
 */
export class OsTokenStore implements TokenStore {
  private keyring?: Promise<Keyring>;

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  private async entry(site: Site) {
    this.keyring ??= import('@napi-rs/keyring');
    let mod: Keyring;
    try {
      mod = await this.keyring;
    } catch (err) {
      throw new KeychainUnavailableError(err);
    }
    return new mod.AsyncEntry(SERVICE, site.wwwroot);
  }

  async get(site: Site, siteCount: number) {
    const fromEnv = this.env[envVarFor(site.alias)] ?? (siteCount === 1 ? this.env.MOODLE_TOKEN : undefined);
    if (fromEnv && fromEnv.trim()) return { token: fromEnv.trim(), source: 'env' as const };
    try {
      const token = await (await this.entry(site)).getPassword();
      return token ? { token, source: 'keychain' as const } : null;
    } catch (err) {
      if (err instanceof KeychainUnavailableError) throw err;
      throw new KeychainUnavailableError(err);
    }
  }

  async set(site: Site, token: string) {
    try {
      await (await this.entry(site)).setPassword(token);
    } catch (err) {
      if (err instanceof KeychainUnavailableError) throw err;
      throw new KeychainUnavailableError(err);
    }
  }

  async delete(site: Site) {
    try {
      return await (await this.entry(site)).deleteCredential();
    } catch (err) {
      if (err instanceof KeychainUnavailableError) throw err;
      throw new KeychainUnavailableError(err);
    }
  }
}
