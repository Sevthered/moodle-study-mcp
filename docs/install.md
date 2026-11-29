# Install

moodle-study-mcp runs on your computer as an MCP server over stdio. Pick the section for the
assistant you use. After installing, [add your site and sign in](sign-in.md).

**Requirements**

- macOS, or Windows (support being verified). Linux is not supported yet.
- Google Chrome or Microsoft Edge, for signing in through the browser (the other sign-in methods
  need no browser automation, see [Sign in](sign-in.md)).
- Node.js 22.13 or later, except in Claude Desktop, which brings its own.

## Claude Desktop

1. Download `moodle-study-mcp-<version>.mcpb` from the
   [latest release](https://github.com/Sevthered/moodle-study-mcp/releases/latest).
2. Open the file. Claude Desktop shows an install dialog; click **Install**.
3. Start a new chat and ask: *"Add my Moodle site https://moodle.example.edu and sign me in."*

The extension has optional settings (Settings → Extensions → Moodle Study (read-only)): a download folder, a
maximum download size, and a site URL and token for sites where browser sign-in does not work. See
[Configuration](configuration.md).

**Updating:** download the new `.mcpb` and open it; Claude Desktop offers to update. Start a new chat
afterwards: a chat that is already open keeps the old tool descriptions.

## Claude Code

```bash
claude mcp add moodle -- npx -y moodle-study-mcp
```

On Windows, `npx` has to be started through `cmd`:

```bash
claude mcp add moodle -- cmd /c npx -y moodle-study-mcp
```

Then, in Claude Code: *"Add my Moodle site https://moodle.example.edu and sign me in."*

## Other MCP clients

Any client that can start a stdio server works. The usual JSON configuration:

```json
{
  "mcpServers": {
    "moodle": {
      "command": "npx",
      "args": ["-y", "moodle-study-mcp"]
    }
  }
}
```

On Windows, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "moodle-study-mcp"]`.

The server talks to the client over *stdio* (its standard input and output): stdout carries only
the MCP protocol, and its log lines go to stderr.

Don't put a Moodle token in this configuration unless you have to: most clients store it in a
plain-text file. Sign in with the browser instead (see [Sign in](sign-in.md)).

## Command line

The same package is also a small command-line tool, for setting up sites and signing in without an
assistant, and for the sign-in methods that are command-line only:

```text
npx moodle-study-mcp help
npx moodle-study-mcp add-site https://moodle.example.edu
npx moodle-study-mcp login
npx moodle-study-mcp status
```

Run with no arguments, it starts the MCP server on stdio (that is what MCP clients run). The full
list of commands is in [Configuration](configuration.md#command-line).

## Uninstall

1. Sign out of every site first, so the tokens are deleted from your keychain: ask *"Remove my
   Moodle site"*, or run `npx moodle-study-mcp remove-site <alias>` for each site.
2. Remove the extension in Claude Desktop (Settings → Extensions), or
   `claude mcp remove moodle` in Claude Code.
3. Optionally delete the configuration folder listed in
   [Configuration](configuration.md#files), and the downloaded files in `Downloads/Moodle Study`.
