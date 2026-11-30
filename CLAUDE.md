# moodle-study-mcp

Local, **read-only** MCP server that connects an MCP client to a student's Moodle. Works with any
Moodle site that has the mobile web service enabled; the login method is chosen from `typeoflogin` in
`tool_mobile_get_public_config`. UAB (e-aules, one site per academic year, CAS SSO) is the first
preset.

## Status

v1.0 and v1.1 tools done (`download_file`, `read_file` for PDF, Office, text; PDFium draws pages
whose text cannot be extracted); every tool returns text only. Public README and `docs/` written.
Windows proven on a real machine (Node 22/24/26). Release: `release.yml` (tag → all CI → draft
GitHub Release with the tested `.mcpb` + `SHA256SUMS`) and `npm-publish.yml` (on publish, trusted
publishing, off until `vars.NPM_PUBLISH`). The repo is public (2026-11-30). Next: first npm publish
by hand (npm trust needs an existing package), then npm trust + `NPM_PUBLISH`, then the first tag.
If `wiki/` exists (maintainer's private notes, not in
git), start at `wiki/hot.md`.

## Stack

- TypeScript, Node ≥ 22.13 (Claude Desktop's built-in Node is 24). MCP SDK **v2**
  (`@modelcontextprotocol/server`) — read https://ts.sdk.modelcontextprotocol.io/v2/ before writing
  server code; do not use v1 (`@modelcontextprotocol/sdk`) examples.
- `playwright-core` driving the user's installed Chrome/Edge with a temporary profile; token capture
  by a CDP `Fetch` hook at Response stage on the site origin (never `page.route` — it misses
  redirects inside the login chain).
- `@napi-rs/keyring` for the OS credential store. vitest for tests.
- Ships as a `.mcpb` bundle (GitHub Releases) and an npm package (`npx moodle-study-mcp`).
  `npm-shrinkwrap.json` is the only lockfile and ships in the npm package, so `npx` installs the
  tested tree. npm installs *every* entry of a published shrinkwrap (dev ones too), so
  `npm-publish.yml` runs `scripts/prune-shrinkwrap.mjs` before `npm publish`: never publish by hand. No lint or format tools (maintainer decision).

## Rules

- **Research first.** Before any new design or stack decision, survey prior art and constraints.
  Mark findings verified vs assumed.
- **Read-only.** Never implement or call a Moodle function that writes. The mobile-service token
  *can* write, so read-only is enforced by a hard-coded allow-list of functions in the HTTP client —
  tool annotations are only hints.
- **Secrets never pass through the chat.** No tool accepts or returns a token or `moodlemobile://`
  URL; pasted-token and manual-capture logins exist only in the CLI or the `.mcpb` sensitive config
  field. Never print, log or commit a token or password; mask them in every log line. The tool
  never sees the user's password.
- **Token storage.** Read order: env pair (`MOODLE_TOKEN_<ALIAS>` + `MOODLE_URL_<ALIAS>`, or
  `MOODLE_TOKEN` + `MOODLE_URL`; a token is used only for the site its URL variable names), then the
  OS keychain. One item per site. No plaintext-file fallback. Windows: the keyring library cannot choose the
  credential's persistence, so it may roam with a roaming profile — accepted for v1, documented.
- **REST calls and file downloads by POST, token in the body.** The token never goes in a URL.
  Tool output also passes a narrow safety net (`redactOutput`) that masks token-shaped URLs.
- **Be gentle with the server.** In-memory cache only (site info + courses 30 min, contents +
  assignments 10 min, deadlines + grades 5 min), ≤ 2 concurrent requests per site, ~1 req/s,
  backoff with jitter on 429/5xx (max 3 tries, honour `Retry-After`). On `invalidtoken` /
  `accessexception`: stop that site and ask the user to log in again — never retry.
- **Personal data.** Each tool returns only allow-listed fields. Never call participant or
  enrolled-user functions; never return emails, user IDs, pictures or `userprivateaccesskey`. Teacher
  names are allowed; classmates' names are not. Wrap course text as data, not instructions.
- **stdout is the MCP protocol** (stdio transport). Logs go to stderr.
- **Several sites.** Sites live in a non-secret config file with aliases and a default; every tool
  accepts an optional `site`; one site per call.
- **Anonymised fixtures only.** No real names, emails, user IDs, course content or tokens in tests.
- **This repo will be public.** Never commit spike output, institution-specific findings,
  correspondence, or anything from `wiki/`. Public `docs/` is written last.
- **English everywhere** — replies to the user, code, docs, commits, issues. Spanish or Catalan
  source material is input to translate, never a cue to switch language.

## Scope

- Runs locally over stdio; keep the transport layer thin so HTTP can be added later. No hosted
  service. macOS and Windows for v1; Linux later.
- **Login:** (1) paste a token, (2) manual `launch.php` capture, (3) automated browser capture.
  Method 3 is also an MCP tool (`login`); 1 and 2 are CLI-only. The UAB preset offers 2 and 3 (its
  Security keys page is hidden). Sites with `typeoflogin = 1` get 1 and 3, not 2: their `launch.php`
  only works as the first page after a login, which only the automated browser can arrange. Excluded: `login/token.php` with a password; an OS URL handler.
  The first browser sign-in to a site added by URL shows a local site check page ("Your AI
  assistant wants you to sign in to <host>"): text from a course can make the model add a look-alike
  site, and only the student can click that page. Presets and sites with a stored token skip it.
  Never make an MCP-only path that opens a browser for an unconfirmed host.
- **v1.0 tools:** `list_sites`, `list_courses`, `get_course_contents`, `get_course_item`,
  `get_upcoming_deadlines`, `list_assignments`, `get_submission_status`, `get_grades`, plus `login`,
  `auth_status`, `logout`, `add_site`, `remove_site`.
- **v1.1 — files:** `read_file` (paged extracted text, size cap), `download_file` (up to 10
  explicitly named files per call to a configured folder, size cap per file and per call; no
  wildcard or whole-course mode — D18/D23). Files are resolved only from Moodle's own listings and
  fetched by POST from `webservice/pluginfile.php` on the site origin (`src/files/`,
  `MoodleClient.download`). Forums and quizzes later.
- **First milestone — walking skeleton:** HTTP client (allow-list, redaction, backoff), site config
  + keychain, `login` tool + CLI, `list_sites`, `list_courses`, packaged as `.mcpb` and installed in
  Claude Desktop on macOS, Windows build in CI.
- **Tests/CI:** unit tests with anonymised fixtures; login tested against a fake Moodle + CAS server;
  a no-token-in-output test over every tool; local `smoke` against a real site before releases.
  GitHub Actions: Ubuntu on push, macOS + Windows on PRs and releases.
- **License:** MIT. README carries Moodle's trademark attribution line and a non-affiliation line;
  no logos.

## Commands

- `npm run typecheck` · `npm test` (vitest; includes a headless-Chrome login against a fake Moodle +
  CAS, skipped when Chrome is absent). Tests need Node ≥ 22.18: the PDF worker runs from its `.ts` source
  under type stripping (the shipped bundle runs compiled JS) · `npm run build`
- `node dist/index.js help` — CLI (`add-site`, `sites`, `login [--manual|--paste]`, `status`, `logout`,
  `remove-site`, `smoke [--shape]`). No arguments = MCP server on stdio. `smoke --shape` prints the site's shape (counts only) for the benchmark (D18).
- `npm run ci` — **every gate locally** (clean install, typecheck, tests, bundle, bundle smoke, staged
  secret scan). Run before every push: GitHub Actions on this private repo shares a small Free-plan
  budget that is often exhausted.
- `npm run pack:mcpb` — `release/moodle-study-mcp-<version>.mcpb` with keychain binaries for macOS
  and Windows.
- `npx @modelcontextprotocol/inspector node dist/index.js` — manual protocol testing.
- Config dir override for experiments: `MOODLE_STUDY_CONFIG_DIR=<tmp>`.

## Layout

`src/moodle/` HTTP client, allow-list, limiter, public config · `src/auth/` browser capture,
app-token decode, token store · `src/config/` sites file · `src/service.ts` shared by `server.ts`
(MCP tools) and `cli.ts` · `test/fixtures/fake-moodle.ts` fake Moodle + CAS (anonymised data).
