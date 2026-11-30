/**
 * Runs the D18 scenarios through headless Claude Code against a bench site and records what each
 * whole task cost: tokens, turns, wall-clock, tool calls, Moodle requests, and the quality checks.
 *
 *   npm run build && node bench/run.ts [--model sonnet] [--runs 3] [--only due-week,grades]
 *     [--parallel 3] [--shape bench/shape-default.json] [--label baseline] [--out results.json]
 *
 * Needs a signed-in `claude` on PATH (uses the subscription). Never in CI. Each run gets a fresh
 * bench site, config folder and download folder; Claude gets no built-in tools, no settings and
 * only this MCP server, so the measured cost is the server's plus a ~600-token floor.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startBenchSite } from './site.ts';
import { TOKEN } from './generate.ts';
import { scenarios, type Check, type RunTrace } from './scenarios.ts';

type Raw = Record<string, unknown>;

const ROOT = path.resolve(import.meta.dirname, '..');
/** Server entry to measure; default this checkout's build. Another commit's build re-measures a baseline on new bench data. */
const SERVER = path.resolve(arg('server', path.join(ROOT, 'dist', 'index.js')));

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}
const model = arg('model', 'sonnet');
const runs = Number(arg('runs', '3'));
const parallel = Number(arg('parallel', '3'));
const only = arg('only', '').split(',').filter(Boolean);
const shapeFile = path.resolve(arg('shape', path.join(ROOT, 'bench', 'shape-default.json')));
const label = arg('label', 'run');
const out = arg('out', '');
/** Folder for full traces (prompt, tool calls with results, answer); synthetic data only. */
const traces = arg('traces', out ? `${out.replace(/\.json$/, '')}.traces` : '');

const SYSTEM = (today: string) =>
  `You are Claude, helping a university student with their studies. The student's Moodle is connected through tools. Today is ${today}. Answer in English, concisely.`;

export interface RunResult {
  scenario: string;
  run: number;
  model: string;
  ok: boolean;
  checks: Check[];
  tokens: { input: number; cache_write: number; cache_read: number; output: number; total: number };
  cost_usd: number;
  turns: number;
  /** Model requests (distinct assistant messages): each re-reads the whole context. */
  api_calls: number;
  wall_ms: number;
  tool_calls: number;
  tool_errors: number;
  tool_result_chars: number;
  tools: string[];
  moodle_requests: number;
  error?: string;
}

function exec(cmd: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    const timer = setTimeout(() => child.kill('SIGTERM'), opts.timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}

const text = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map((c) => (typeof c === 'string' ? c : String((c as Raw).text ?? ''))).join('\n') : '';

async function runOne(scenarioId: string, run: number, promptOverride?: string): Promise<RunResult> {
  const shape = JSON.parse(fs.readFileSync(shapeFile, 'utf8'));
  const site = await startBenchSite(shape, { seed: 1 });
  const sc = scenarios(site.data).find((s) => s.id === scenarioId)!;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `mss-bench-${scenarioId}-`));
  const configDir = path.join(tmp, 'config');
  const downloadDir = path.join(tmp, 'downloads');
  fs.mkdirSync(downloadDir);
  const serverEnv = { MOODLE_STUDY_CONFIG_DIR: configDir, MOODLE_URL: site.wwwroot, MOODLE_TOKEN: TOKEN, MOODLE_DOWNLOAD_DIR: downloadDir };
  const base: RunResult = {
    scenario: scenarioId, run, model, ok: false, checks: [], tokens: { input: 0, cache_write: 0, cache_read: 0, output: 0, total: 0 },
    cost_usd: 0, turns: 0, api_calls: 0, wall_ms: 0, tool_calls: 0, tool_errors: 0, tool_result_chars: 0, tools: [], moodle_requests: 0,
  };
  try {
    const added = await exec('node', [SERVER, 'add-site', site.wwwroot], { cwd: tmp, env: { ...process.env, ...serverEnv }, timeoutMs: 30_000 });
    if (added.code !== 0) throw new Error(`add-site failed: ${added.stderr.slice(0, 200)}`);
    site.calls.clear();
    fs.writeFileSync(path.join(tmp, 'mcp.json'), JSON.stringify({ mcpServers: { moodle: { command: 'node', args: [SERVER], env: serverEnv } } }));
    const today = new Date(site.data.now * 1000).toISOString().slice(0, 10);
    const started = Date.now();
    const r = await exec(
      'claude',
      ['-p', promptOverride ?? sc.prompt, '--model', model, '--tools', '', '--strict-mcp-config', '--mcp-config', 'mcp.json', '--setting-sources', '', '--allowedTools', 'mcp__moodle',
        '--system-prompt', SYSTEM(today), '--no-session-persistence', '--output-format', 'stream-json', '--verbose'],
      { cwd: tmp, env: process.env, timeoutMs: 15 * 60_000 },
    );
    base.wall_ms = Date.now() - started;

    const trace: RunTrace = { answer: '', tools: [], downloadDir };
    const pending = new Map<string, RunTrace['tools'][number]>();
    let result: Raw | null = null;
    const messageIds = new Set<string>();
    for (const line of r.stdout.split('\n')) {
      if (!line.trim()) continue;
      let m: Raw;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      const content = ((m.message as Raw | undefined)?.content ?? []) as Raw[];
      if (m.type === 'assistant') {
        messageIds.add(String((m.message as Raw | undefined)?.id ?? ''));
        for (const c of content) {
          if (c.type === 'tool_use') {
            const call = { name: String(c.name), input: (c.input ?? {}) as Raw, result: '', isError: false };
            pending.set(String(c.id), call);
            trace.tools.push(call);
          }
        }
      } else if (m.type === 'user') {
        for (const c of content) {
          if (c.type !== 'tool_result') continue;
          const call = pending.get(String(c.tool_use_id));
          if (!call) continue;
          call.result = text(c.content);
          call.isError = c.is_error === true;
        }
      } else if (m.type === 'result') {
        result = m;
      }
    }
    if (!result) throw new Error(`no result from claude (exit ${r.code}): ${r.stderr.slice(0, 300)}`);
    trace.answer = String(result.result ?? '');
    const u = (result.usage ?? {}) as Raw;
    const n = (k: string) => Number(u[k] ?? 0);
    base.tokens = { input: n('input_tokens'), cache_write: n('cache_creation_input_tokens'), cache_read: n('cache_read_input_tokens'), output: n('output_tokens'), total: 0 };
    base.tokens.total = base.tokens.input + base.tokens.cache_write + base.tokens.cache_read + base.tokens.output;
    base.cost_usd = Number(result.total_cost_usd ?? 0);
    base.turns = Number(result.num_turns ?? 0);
    base.api_calls = messageIds.size;
    base.tool_calls = trace.tools.length;
    base.tool_errors = trace.tools.filter((t) => t.isError).length;
    base.tool_result_chars = trace.tools.reduce((s, t) => s + t.result.length, 0);
    base.tools = trace.tools.map((t) => t.name.replace(/^mcp__moodle__/, ''));
    base.moodle_requests = [...site.calls.values()].reduce((s, v) => s + v, 0);
    base.checks = sc.check(trace);
    base.ok = result.is_error !== true && base.checks.every((c) => c.ok);
    fs.writeFileSync(path.join(tmp, 'answer.md'), trace.answer);
    if (traces && !promptOverride) {
      fs.mkdirSync(traces, { recursive: true });
      fs.writeFileSync(path.join(traces, `${scenarioId}-${model}-${run}.json`), `${JSON.stringify({ prompt: sc.prompt, answer: trace.answer, tools: trace.tools }, null, 1)}\n`);
    }
    return base;
  } catch (err) {
    return { ...base, error: (err as Error).message };
  } finally {
    await site.close();
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
}

async function main() {
  if (!fs.existsSync(SERVER)) throw new Error('dist/index.js missing: run npm run build first.');
  const probe = await startBenchSite(JSON.parse(fs.readFileSync(shapeFile, 'utf8')), { seed: 1 });
  const ids = scenarios(probe.data).map((s) => s.id).filter((id) => !only.length || only.includes(id));
  await probe.close();
  // Warm the prompt cache with the same system prompt and tool definitions, so every measured run
  // starts warm (as a Desktop session does) and costs compare across changes. Not recorded.
  await runOne(ids[0]!, 0, 'Reply with the single word: ok');
  const jobs = ids.flatMap((id) => Array.from({ length: runs }, (_, k) => ({ id, run: k + 1 })));
  const results: RunResult[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(parallel, jobs.length) }, async () => {
      while (next < jobs.length) {
        const job = jobs[next++]!;
        const r = await runOne(job.id, job.run);
        results.push(r);
        const failed = r.checks.filter((c) => !c.ok).map((c) => c.name);
        console.error(
          `${r.scenario} #${r.run}: ${r.ok ? 'ok' : 'FAIL'} · ${r.tokens.total} tok · ${r.turns} turns · ${r.api_calls} requests · ${(r.wall_ms / 1000).toFixed(0)} s · ${r.tool_calls} tools · ${r.moodle_requests} Moodle req` +
            (r.error ? ` · error: ${r.error}` : '') + (failed.length ? ` · failed: ${failed.join('; ')}` : ''),
        );
      }
    }),
  );
  results.sort((a, b) => a.scenario.localeCompare(b.scenario) || a.run - b.run);
  const summary = ids.map((id) => {
    const rs = results.filter((r) => r.scenario === id && !r.error);
    return {
      scenario: id, runs: rs.length, passed: rs.filter((r) => r.ok).length,
      tokens: median(rs.map((r) => r.tokens.total)), output_tokens: median(rs.map((r) => r.tokens.output)), turns: median(rs.map((r) => r.turns)), api_calls: median(rs.map((r) => r.api_calls)),
      wall_s: median(rs.map((r) => r.wall_ms)) / 1000, tool_calls: median(rs.map((r) => r.tool_calls)), tool_result_chars: median(rs.map((r) => r.tool_result_chars)),
      moodle_requests: median(rs.map((r) => r.moodle_requests)), cost_usd: Math.round(median(rs.map((r) => r.cost_usd * 1e4))) / 1e4,
    };
  });
  console.table(summary);
  const record = { label, model, date: new Date().toISOString(), shape: path.basename(shapeFile), summary, results };
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(out, `${JSON.stringify(record, null, 1)}\n`);
    console.error(`written: ${out}`);
  }
}

await main();
