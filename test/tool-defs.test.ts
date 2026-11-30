import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { createServer } from '../src/server.js';
import { Service } from '../src/service.js';
import { SiteStore } from '../src/config/sites.js';
import { MemoryTokenStore } from './fixtures/memory-token-store.js';

let client: Client;
beforeAll(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mss-defs-'));
  const service = new Service({ sites: new SiteStore(path.join(dir, 'sites.json')), tokens: new MemoryTokenStore() });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(service).connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
});
afterAll(() => client.close());

describe('tool definitions (re-read on every model request, D18)', () => {
  it('carry no JSON Schema boilerplate, and stay within the size budget', async () => {
    const { tools } = await client.listTools();
    const text = JSON.stringify(tools.map((t) => t.inputSchema));
    for (const noise of ['$schema', '9007199254740991', 'maxLength', 'minLength', '"exclusiveMinimum":0']) expect(text).not.toContain(noise);
    const visible = tools.reduce((n, t) => n + (t.description ?? '').length + JSON.stringify(t.inputSchema).length, 0);
    // Baseline was 11,858 characters; raise this only on purpose, with bench numbers.
    expect(visible).toBeLessThan(7_500);
  });

  it('still validate arguments in full: limits hidden from the schema are enforced', async () => {
    // No site is configured here: a call that passed validation would fail with "No Moodle site configured" instead.
    const text = (r: Awaited<ReturnType<Client['callTool']>>) => (r.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('');
    const passes = await client.callTool({ name: 'get_course_item', arguments: { cmid: 5 } });
    expect(text(passes)).toMatch(/No Moodle site configured/);
    for (const [name, args] of [
      ['list_courses', { site: 'x'.repeat(65) }],
      ['get_course_item', { cmid: 0 }],
      ['get_course_item', { cmid: Number.MAX_SAFE_INTEGER + 2 }],
      ['read_file', { cmid: 5, file: '' }],
      ['get_course_contents', { course: 0 }],
      ['get_course_contents', { course: '' }],
      ['get_course_contents', { course: 'x' }],
      ['download_file', { files: [] }],
      ['download_file', { files: [{ cmid: 0, file: 'a.pdf' }] }],
    ] as const) {
      const r = await client.callTool({ name, arguments: args });
      expect(r.isError, name).toBe(true);
      expect(text(r), name).not.toMatch(/No Moodle site configured/);
    }
  });
});

describe('lean() keeps argument names that look like schema keywords (review #7)', async () => {
  const z = await import('zod');
  const { lean } = await import('../src/tools/common.js');
  it('drops maxLength as a constraint but keeps a property called maxLength', () => {
    const schema = lean(z.object({ maxLength: z.number().int().max(5).describe('n'), name: z.string().max(10) }));
    const json = schema['~standard'].jsonSchema.input({ target: 'draft-2020-12' }) as { properties: Record<string, Record<string, unknown>> };
    expect(Object.keys(json.properties)).toEqual(['maxLength', 'name']);
    expect(json.properties.name).not.toHaveProperty('maxLength');
    expect(json.properties.maxLength!.maximum).toBe(5);
  });
});
