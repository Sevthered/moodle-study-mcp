# moodle-study-mcp

A local, **read-only** [MCP](https://modelcontextprotocol.io) server for students using the
**Moodle™ LMS**. It lets an AI assistant such as Claude read your courses — and, soon, deadlines,
assignments and grades — from your institution's Moodle.

> **Status: early development (walking skeleton).** Not ready for general use.

- **Read-only.** The server refuses every Moodle function that is not on a fixed read-only list.
- **Your password never touches it.** You sign in through your institution's normal login page in a
  browser window. The resulting token is stored in your OS keychain and never shown to the model.
- **Local.** Runs on your computer over stdio. No hosted service.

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
