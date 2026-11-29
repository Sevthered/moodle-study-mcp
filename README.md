# moodle-study-mcp

A local, **read-only** [MCP](https://modelcontextprotocol.io) server for students using the
**Moodle™ LMS**. It lets an AI assistant such as Claude read your courses, deadlines, assignments,
submissions and grades from your institution's Moodle, and read or download course files.

> **Status: early development.** Not ready for general use.

- **Read-only.** The server refuses every Moodle function that is not on a fixed read-only list.
- **Your password never touches it.** You sign in through your institution's normal login page in a
  browser window. The resulting token is stored in your OS keychain and never shown to the model.
- **Local.** Runs on your computer over stdio. No hosted service.
- **What the assistant sees.** The tools return only a fixed set of fields about you and your
  courses — never other students' names, emails or IDs from Moodle itself. **Course files are
  different:** `read_file` passes a file's text as it is, so a file your teacher published to the
  class (for example a marks list by student ID) reaches the assistant, and the AI service behind
  it, exactly as you could open it in Moodle.

## Getting started

It works with any Moodle site that has the Moodle mobile web service turned on (most institutions
do, since that is what the official Moodle app uses). Add your site by the address you open it at,
then sign in:

```bash
moodle-study-mcp add-site https://moodle.example.edu
moodle-study-mcp login
```

Or ask your assistant: *"Add my Moodle site https://moodle.example.edu and sign me in."*

To try it without your own institution, use Moodle's public demo site,
`https://school.moodledemo.net` (Mount Orange School): sign in with one of its demo student
accounts. The demo is reset every hour on the hour.

Some institutions that use one Moodle site per academic year have a preset that fills in the address
for you (`add-site --preset <id> --year 2026-27`). Presets contain only public connection settings.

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
- **No warranty, no liability.** The software is provided "as is", without warranty of any kind (see
  the [MIT License](LICENSE)). The authors and contributors are not liable for any claim, damages or
  other liability arising from your use of it, including disciplinary, academic or account
  consequences under your institution's rules.

## Development

```bash
npm install
npm run typecheck
npm test
npm run build && node dist/index.js help
npm run pack:mcpb      # builds release/moodle-study-mcp-<version>.mcpb
```

## License and trademarks

MIT — see [LICENSE](LICENSE).

The word Moodle and associated Moodle logos are trademarks or registered trademarks of Moodle Pty Ltd
or its related affiliates. This project is not affiliated with, endorsed by or supported by Moodle Pty
Ltd, the Moodle project, or any university or school, including those that have a preset.
