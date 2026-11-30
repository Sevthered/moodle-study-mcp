# Benchmark

Measures what a whole study task costs through this server: tokens, model turns, wall-clock,
tool calls and Moodle requests. It also checks that each answer is still correct. It runs
headless Claude Code against a synthetic Moodle on `127.0.0.1`, so no real site or personal
data is involved.

```sh
npm run bench -- --runs 3 --model sonnet --out results.json   # all five scenarios
npm run bench -- --only grades --runs 1                         # one scenario
npm run bench:serve                                             # the synthetic site, by hand
```

Needs a signed-in `claude` on PATH; each run uses your Claude plan. Not run in CI.

- **Scenarios** (`scenarios.ts`): what's due in the next 7 days; prepare one assignment (brief
  and attached files); grades overview; download every PDF of one topic; study one long PDF.
  Each one checks facts known from the generated data, such as the deadlines listed, the grades
  stated, the files saved, and whether the whole PDF was read. A run that fails a check counts
  as failed, whatever it cost.
- **Site** (`generate.ts`, `site.ts`): built from a *shape*. A shape holds counts, lengths, sizes
  and types only (`moodle-study-mcp smoke --shape`), never names or content. `shape-default.json`
  is a rounded generic shape; pass `--shape your-shape.json` to benchmark against your own
  site's size.
- **Isolation:** Claude gets no built-in tools, no settings and only this server. An empty run
  costs about 600 tokens.
- **Assumed, not measured:** PDF length (about one page per 50 KB, 1–60 pages, about 1,500
  characters each) and which work is submitted or graded.
