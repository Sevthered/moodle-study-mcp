import { redact } from './redact.js';

type Level = 'debug' | 'info' | 'warn' | 'error';
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = ORDER[(process.env.MOODLE_STUDY_LOG as Level) ?? 'info'] ?? ORDER.info;

/** stderr only: stdout belongs to the MCP protocol. Every line is redacted. */
export function log(level: Level, message: string): void {
  if (ORDER[level] < threshold) return;
  process.stderr.write(`[moodle-study-mcp] ${level}: ${redact(message)}\n`);
}
