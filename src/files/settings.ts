import os from 'node:os';
import path from 'node:path';
import { log } from '../log.js';

/**
 * A setting from the environment. Empty, or a literal "${…}" (Claude Desktop passes the template
 * through when an optional user_config field is left blank), means unset.
 */
export function envSetting(name: string, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env[name]?.trim();
  return value && !value.startsWith('${') ? value : undefined;
}

export const DEFAULT_MAX_DOWNLOAD_MB = 100;
export const MAX_DOWNLOAD_MB_RANGE = [1, 500] as const;

export interface DownloadSettings {
  /** Absolute folder files are saved under (one subfolder per course). */
  dir: string;
  /** True for our own default folder, which may be created; a user-chosen folder must exist. */
  isDefault: boolean;
  maxBytes: number;
}

export function downloadSettings(env: NodeJS.ProcessEnv = process.env): DownloadSettings {
  const custom = envSetting('MOODLE_DOWNLOAD_DIR', env);
  if (custom !== undefined && !path.isAbsolute(custom)) {
    throw new Error('The download folder setting must be an absolute path. Change it in the extension settings.');
  }
  let mb = DEFAULT_MAX_DOWNLOAD_MB;
  const raw = envSetting('MOODLE_MAX_DOWNLOAD_MB', env);
  if (raw !== undefined) {
    const n = Number(raw);
    if (Number.isFinite(n)) mb = Math.min(MAX_DOWNLOAD_MB_RANGE[1], Math.max(MAX_DOWNLOAD_MB_RANGE[0], n));
    else log('warn', `ignoring MOODLE_MAX_DOWNLOAD_MB (not a number); using ${DEFAULT_MAX_DOWNLOAD_MB} MB`);
  }
  return {
    dir: custom ?? path.join(os.homedir(), 'Downloads', 'Moodle Study'),
    isDefault: custom === undefined,
    maxBytes: Math.floor(mb * 1_048_576),
  };
}
