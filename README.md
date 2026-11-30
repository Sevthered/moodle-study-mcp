# moodle-study-mcp

A local, **read-only** [MCP](https://modelcontextprotocol.io) server for students using the
**Moodle™ LMS**. It lets an AI assistant such as Claude read your courses, deadlines, assignments,
submissions and grades from your institution's Moodle, and read or download course files.

> **Status: beta (0.x), not released yet.** Until the first release is on GitHub and npm, build it
> from source (see [Development](#development)). Tested on macOS; Windows support is being verified;
> Linux is not supported yet.

- **Read-only.** The server refuses every Moodle function that is not on a fixed list of read-only
  functions (an "allow-list"). It cannot submit, post, edit or delete anything in Moodle.
- **Your password never touches it.** You sign in on your institution's normal login page in a
  browser window. The resulting token is stored in your operating system's keychain and is never
  shown to the AI.
- **Local.** It runs on your computer. No server in between, no account, no telemetry.
- **Any Moodle.** It works with any Moodle site that has the Moodle mobile web service turned on.
  Most do, because the official Moodle app needs it.

## What you can ask

- *"What do I have due this week?"*
- *"Summarise the instructions for the lab 3 assignment and tell me what I've handed in."*
- *"How am I doing in Linear Algebra? Show every grade and the teacher's feedback."*
- *"Read the slides for topic 4 and make me a one-page summary."*
- *"Save the exam formula sheet to my computer."*

## Install

| You use | Install |
|---|---|
| **Claude Desktop** | Download `moodle-study-mcp-<version>.mcpb` from the [latest release](https://github.com/Sevthered/moodle-study-mcp/releases/latest) and open it. Claude Desktop shows an install dialog. |
| **Claude Code** | `claude mcp add moodle -- npx -y moodle-study-mcp` (on Windows: `claude mcp add moodle -- cmd /c npx -y moodle-study-mcp`) |
| **Another MCP client** | Run `npx -y moodle-study-mcp` as a stdio server (see [docs/install.md](docs/install.md)). |

Claude Desktop brings its own Node.js. For `npx`, you need Node.js 22.13 or later. Signing in
through the browser needs Google Chrome or Microsoft Edge installed.

The `.mcpb` is not code-signed. To check a download, compare it with `SHA256SUMS` in the same
release, or run `gh attestation verify moodle-study-mcp-<version>.mcpb --repo Sevthered/moodle-study-mcp`
(the release workflow attests every bundle it builds). The npm package carries npm provenance.

## Get started

1. **Add your Moodle site** by the address you open it at. Ask your assistant:
   *"Add my Moodle site https://moodle.example.edu"*, or run
   `npx moodle-study-mcp add-site https://moodle.example.edu`.
2. **Sign in.** Ask *"Sign me in to Moodle"*. A browser window opens on your institution's login
   page. Sign in as usual, including any two-factor step. The window closes by itself.
3. **Ask away.** Start with *"List my courses"*.

Want to try it first? Moodle's public demo site, `https://school.moodledemo.net` (Mount Orange
School), works with it. Its login page lists demo student accounts, and it is reset every hour on
the hour.

## Documentation

- [Install](docs/install.md): Claude Desktop, Claude Code, other MCP clients, the command line
- [Sign in](docs/sign-in.md): the three sign-in methods, where the token is kept, signing out
- [Tools](docs/tools.md): every tool, its arguments, and what reading files can and cannot do
- [Privacy and security](docs/privacy-and-security.md): what the assistant sees, what it never sees
- [Configuration](docs/configuration.md): several sites, settings, environment variables, files
- [Troubleshooting](docs/troubleshooting.md)

## What the assistant sees

The tools return only a fixed set of fields about you and your courses, and never ask Moodle for
other people's records (no participant lists, emails or user IDs). **Text and files that teachers
wrote are passed as they are:** a course description, a page, a teacher's feedback or a file read
with `read_file` reaches the assistant, and the AI service behind it, exactly as you could open it in
Moodle, including any names or student IDs in it, such as a marks list. See
[Privacy and security](docs/privacy-and-security.md).

## Your responsibility

This is an independent, unofficial tool. You decide whether to use it, with which Moodle site and
with which AI assistant. By using it, you accept that:

- **Your institution's rules are yours to follow.** Universities and schools set their own rules on
  accessing their systems with third-party software, on sending course material or other people's
  data to outside services such as AI assistants, and on using AI in coursework. Read your
  institution's acceptable-use policy and your subjects' rules on AI before you use this tool. If
  they do not allow it, do not use it.
- **What reaches your AI provider is your choice.** Everything the tools return is sent to the AI
  client and provider you chose, under their terms and privacy policy.
- **Course materials belong to their authors.** Reading a file through this tool gives you no right
  to copy, share or reuse it beyond what your institution allows.
- **Academic integrity is yours.** How you use an AI assistant in your studies is your
  responsibility.
- **Your institution can see the use.** Like the official Moodle app, this tool signs in as you and
  its requests appear in Moodle's logs under your account.
- **No warranty, no liability.** The software is provided "as is", without warranty of any kind (see
  the [MIT License](LICENSE)). The authors and contributors are not liable for any claim, damages or
  other liability arising from your use of it, including disciplinary, academic or account
  consequences under your institution's rules.

## Development

```bash
npm install
npm run typecheck
npm test                 # vitest; includes a browser sign-in against a fake Moodle (skipped without Chrome)
npm run build && node dist/index.js help
npm run pack:mcpb        # builds release/moodle-study-mcp-<version>.mcpb
npm run ci               # every gate: clean install, typecheck, tests, bundle, bundle smoke, secret scan
```

Tests need Node.js 22.18 or later. Test data is invented: no real names, IDs, course content or tokens.

## License and trademarks

MIT — see [LICENSE](LICENSE). The bundle includes PDFium and other third-party components under
their own licenses — see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

The word Moodle and associated Moodle logos are trademarks or registered trademarks of Moodle Pty Ltd
or its related affiliates. This project is not affiliated with, endorsed by or supported by Moodle Pty
Ltd, the Moodle project, or any university or school, including those that have a preset.
