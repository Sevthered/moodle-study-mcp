/**
 * Serves a synthetic Moodle of a given shape until Ctrl-C, for manual runs:
 *   node bench/serve.ts [shape.json] [--port 8765]
 * prints the MOODLE_URL / MOODLE_TOKEN pair to give the server.
 */
import fs from 'node:fs';
import path from 'node:path';
import { startBenchSite } from './site.ts';
import { TOKEN } from './generate.ts';

const args = process.argv.slice(2);
const shapeFile = args.find((a) => a.endsWith('.json')) ?? path.join(import.meta.dirname, 'shape-default.json');
const port = args.includes('--port') ? Number(args[args.indexOf('--port') + 1]) : 0;
const site = await startBenchSite(JSON.parse(fs.readFileSync(shapeFile, 'utf8')), { port });
const files = [...site.data.files.values()];
console.log(`bench site: ${site.data.courses.length} courses, ${site.data.cms.size} activities, ${files.length} files (${(files.reduce((s, f) => s + f.bytes.length, 0) / 1e6).toFixed(1)} MB), ${site.data.events.length} events`);
console.log(`MOODLE_URL=${site.wwwroot}`);
console.log(`MOODLE_TOKEN=${TOKEN}`);
process.on('SIGINT', () => void site.close().then(() => process.exit(0)));
