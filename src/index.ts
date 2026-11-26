#!/usr/bin/env node
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createServer } from './server.js';
import { COMMANDS, runCli } from './cli.js';
import { Service } from './service.js';
import { log } from './log.js';

const [, , first] = process.argv;

if (first && COMMANDS.has(first)) {
  process.exitCode = await runCli(process.argv.slice(2));
} else if (first && first !== 'serve') {
  process.stderr.write(`Unknown command "${first}". Run "moodle-study-mcp help".\n`);
  process.exitCode = 2;
} else {
  const service = new Service();
  const handle = serveStdio(() => createServer(service), { onerror: (e) => log('error', e.message) });
  log('info', 'MCP server listening on stdio');
  const stop = () => void handle.close();
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
