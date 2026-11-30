import { envSuffix, normalizeWwwroot, type Site } from '../config/sites.js';
import { envSetting } from '../config/env.js';
import { log } from '../log.js';
import { ReasonError } from '../errors.js';

const SERVICE = 'moodle-study-mcp';

export type TokenSource = 'env' | 'keychain';

export class KeychainUnavailableError extends Error {
  constructor(cause: unknown) {
    super(
      `The OS credential store is not available (${(cause as Error)?.message ?? cause}). ` +
        'moodle-study-mcp never falls back to a plaintext file. Set MOODLE_TOKEN and MOODLE_URL in the client config instead.',
    );
    this.name = 'KeychainUnavailableError';
  }
}

/** Per-site env var name: MOODLE_TOKEN_2026_27 for alias "2026-27". */
export function envVarFor(alias: string): string {
  return `MOODLE_TOKEN_${envSuffix(alias)}`;
}

/** The URL variable that must accompany a token variable: MOODLE_TOKEN_X needs MOODLE_URL_X. */
export function urlVarFor(tokenVar: string): string {
  return tokenVar.replace(/^MOODLE_TOKEN/, 'MOODLE_URL');
}

export interface TokenStore {
  get(site: Site): Promise<{ token: string; source: TokenSource } | null>;
  set(site: Site, token: string): Promise<void>;
  delete(site: Site): Promise<boolean>;
}

type Keyring = typeof import('@napi-rs/keyring');

/**
 * Read order: per-site env pair (MOODLE_TOKEN_<ALIAS> + MOODLE_URL_<ALIAS>), then the generic pair
 * (MOODLE_TOKEN + MOODLE_URL), then the OS keychain (one item per wwwroot). An env token is used
 * only when its URL variable names this site's wwwroot, so it can never be sent to another site.
 * Never args, never a file.
 */
export class OsTokenStore implements TokenStore {
  private keyring?: Promise<Keyring>;
  private readonly warned = new Set<string>();

  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  /** The env token for this site, if a token variable is set and its URL variable matches. */
  private fromEnv(site: Site): string | null {
    for (const tokenVar of [envVarFor(site.alias), 'MOODLE_TOKEN']) {
      // A blank Claude Desktop setting arrives as a literal "${user_config.…}": unset, never a token.
      const token = envSetting(tokenVar, this.env);
      if (!token) continue;
      const urlVar = urlVarFor(tokenVar);
      const url = envSetting(urlVar, this.env);
      let matches = false;
      try {
        matches = !!url && normalizeWwwroot(url) === site.wwwroot;
      } catch {
        /* invalid URL: treated as no match */
      }
      if (matches) return token;
      if (tokenVar !== 'MOODLE_TOKEN' || !url) this.warnOnce(tokenVar, url ? `${tokenVar} is ignored for ${site.alias}: ${urlVar} is not ${site.wwwroot}.` : `${tokenVar} is ignored: set ${urlVar} to the site URL it belongs to.`);
    }
    return null;
  }

  private warnOnce(key: string, message: string) {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    log('warn', message);
  }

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

  async get(site: Site) {
    const fromEnv = this.fromEnv(site);
    if (fromEnv) return { token: fromEnv, source: 'env' as const };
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

  /**
   * Throws KeychainUnavailableError only if the keychain cannot be used at all (then nothing can
   * be stored in it either); any other failure is a real delete failure.
   */
  async delete(site: Site) {
    const entry = await this.entry(site);
    try {
      return await entry.deleteCredential();
    } catch (err) {
      throw new ReasonError('keychain-delete-failed', `The OS keychain did not delete the token (${(err as Error)?.message ?? err}).`);
    }
  }
}
