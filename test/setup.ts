import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// No test may ever write to the real ~/Downloads/Moodle Study: every test process starts with a
// throwaway download folder. Tests that need another folder set it and restore this one.
process.env.MOODLE_DOWNLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-downloads-'));
delete process.env.MOODLE_MAX_DOWNLOAD_MB;
