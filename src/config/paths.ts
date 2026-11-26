import os from 'node:os';
import path from 'node:path';

/**
 * Non-secret config directory. On Windows it avoids %APPDATA%: Claude Desktop is MSIX-packaged
 * there and its AppData writes are virtualised, invisible to the same tool run from a terminal.
 */
export function configDir(): string {
  if (process.env.MOODLE_STUDY_CONFIG_DIR) return process.env.MOODLE_STUDY_CONFIG_DIR;
  const home = os.homedir();
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'moodle-study-mcp');
  if (process.platform === 'win32') return path.join(home, '.moodle-study-mcp');
  return path.join(process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'moodle-study-mcp');
}
