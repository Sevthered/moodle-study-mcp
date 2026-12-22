/**
 * Calls tools directly against a bench site, without a model, and prints each result's size (or
 * its text with --show): a cheap way to see where a scenario's characters go.
 *   npm run build && node bench/probe.ts '<tool>' '<json args>' [--show] ...
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { startBenchSite } from './site.ts';
import { TOKEN } from './generate.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const { createServer } = await import(path.join(ROOT, 'dist/server.js'));
const { Service } = await import(path.join(ROOT, 'dist/service.js'));
const { SiteStore } = await import(path.join(ROOT, 'dist/config/sites.js'));

const site = await startBenchSite(JSON.parse(fs.readFileSync(path.join(ROOT, 'bench/shape-default.json'), 'utf8')), { seed: 1 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-probe-'));
Object.assign(process.env, { MOODLE_URL: site.wwwroot, MOODLE_TOKEN: TOKEN, MOODLE_DOWNLOAD_DIR: path.join(tmp, 'dl') });
fs.mkdirSync(path.join(tmp, 'dl'));
const service = new Service({ sites: new SiteStore(path.join(tmp, 'sites.json')), allowHttp: true });
const [a, b] = InMemoryTransport.createLinkedPair();
await createServer(service).connect(a);
const client = new Client({ name: 'probe', version: '0' });
await client.connect(b);
await client.callTool({ name: 'add_site', arguments: { url: site.wwwroot } });

const args = process.argv.slice(2);
const show = args.includes('--show');
const list = await client.listTools();
console.log(`tools/list: ${JSON.stringify(list.tools).length} chars`);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--show') continue;
  const name = args[i]!;
  const input = args[i + 1] && args[i + 1]!.startsWith('{') ? JSON.parse(args[++i]!) : {};
  site.calls.clear();
  const t = Date.now();
  const r = await client.callTool({ name, arguments: input });
  const text = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? `[${c.type}]`).join('\n');
  console.log(`${name} ${JSON.stringify(input)}: ${text.length} chars, ${Date.now() - t} ms, ${[...site.calls.values()].reduce((s, v) => s + v, 0)} Moodle req${r.isError ? ', ERROR' : ''}`);
  if (show) console.log(text, '\n---');
}
await client.close();
await site.close();
