# moodle-student-mcp

Local, **read-only** MCP server that connects an MCP client to a student's Moodle. Works with any
Moodle site that has the mobile web service enabled; the login method is chosen from `typeoflogin` in
`tool_mobile_get_public_config`. UAB (e-aules, one site per academic year, CAS SSO) is the first
preset. Working name — the final name is decided after the trademark review.

## Status

**Design phase. No code yet.** Language, MCP SDK, packaging and token storage are **pending
research** — do not pick them from memory. If `wiki/` exists (maintainer's private notes, not in
git), start at `wiki/hot.md`.

## Rules

- **Research first.** Before any design or stack decision, survey prior art: what other projects do,
  what they use, which constraints they hit and how they solved them. Mark findings verified vs
  assumed.
- **Read-only.** Never implement or call a Moodle function that writes (submissions, forum posts,
  messages, grades, preferences). The mobile-service token *can* write, so read-only is enforced by
  a hard-coded allow-list of functions in the HTTP client — tool annotations are only hints.
- **Secrets.** Never ask for, print, log or commit a token or password. The tool never sees the
  user's password. Tokens go to the OS credential store (exact mechanism pending research); mask them
  in every log line.
- **REST calls by POST, token in the body.** The token goes in a URL only when downloading from
  `webservice/pluginfile.php`.
- **Be gentle with the server.** Cache, low concurrency, exponential backoff, download size caps.
- **stdout is the MCP protocol** (stdio transport). Logs go to stderr.
- **Several sites.** A student may have one site per academic year; every tool accepts an optional
  `site`.
- **Anonymised fixtures only.** No real names, emails, user IDs, course content or tokens in tests.
- **This repo will be public.** Never commit spike output, institution-specific findings,
  correspondence, or anything from `wiki/`. Public `docs/` is written last.
- **English everywhere** — replies to the user, code, docs, commits, issues. Spanish or Catalan
  source material is input to translate, never a cue to switch language.

## Decided scope

- **Runs locally over stdio.** Keep the transport layer thin so a self-hosted HTTP transport can be
  added later. No hosted service.
- **Platforms:** macOS and Windows for v1. Linux is a later tier.
- **Login methods in v1:** (1) paste a token from Security keys (`/user/managetoken.php`);
  (2) manual `launch.php` capture of the `moodlemobile://token=…` redirect; (3) automated capture by
  driving the user's installed browser. **Excluded:** `login/token.php` with username + password, and
  registering an OS `moodlemobile://` handler.
- **v1.0 — core study loop:** whoami/sites, list courses, course contents, upcoming deadlines,
  assignments + submission status, grades.
- **v1.1 — files:** list resources, download, text extraction. Forums and quizzes later.
- **License:** MIT.

## Commands

None yet. Added once the stack is chosen.
