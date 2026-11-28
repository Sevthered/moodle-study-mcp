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
or its related affiliates. This project is not affiliated with or endorsed by Moodle Pty Ltd or by any
university.
