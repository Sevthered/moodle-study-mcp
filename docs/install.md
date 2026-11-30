# Install

moodle-study-mcp is an MCP server. It operates on your computer and connects to your assistant
through stdio. Use the section for your assistant. After you install the server,
[add your Moodle site and sign in](sign-in.md).

## Necessary software

- macOS or Windows. You cannot use the server on Linux at this time.
- Google Chrome or Microsoft Edge, for the browser sign-in. The other sign-in methods do not use
  Chrome or Edge. Refer to [Sign in](sign-in.md).
- Node.js 22.13 or newer. Claude Desktop includes Node.js, thus this item does not apply to Claude
  Desktop.

## Claude Desktop

1. Download `moodle-study-mcp-<version>.mcpb` from the
   [last release](https://github.com/Sevthered/moodle-study-mcp/releases/latest).
2. Open the file.
3. In the install dialog, click **Install**.
4. Start a new chat.
5. Tell your assistant: *"Add my Moodle site https://moodle.example.edu and sign me in."*

The extension has optional values in **Settings** > **Extensions** > **Moodle Study (read-only)**:

- A download folder.
- The largest file that `download_file` saves.
- A Moodle site URL and a token, for sites where the browser sign-in does not operate.

Refer to [Configuration](configuration.md#optional-values).

### Update the extension

1. Download the new `.mcpb` file.
2. Open the file.
3. In the dialog, click the button that updates the extension.
4. Start a new chat.

A chat that you opened before the update keeps the previous tool descriptions. Thus, you must
start a new chat after each update.

## Claude Code

On macOS, run this command:

```bash
claude mcp add moodle -- npx -y moodle-study-mcp
```

On Windows, `npx` must start through `cmd`. Run this command:

```bash
claude mcp add moodle -- cmd /c npx -y moodle-study-mcp
```

Then tell Claude Code: *"Add my Moodle site https://moodle.example.edu and sign me in."*

## Other MCP clients

You can use all MCP clients that can start a stdio server. This is the usual JSON configuration:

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

The server and the client send data to each other through stdio (standard input and standard
output). The server writes only the MCP protocol to stdout. It writes its log lines to stderr.

CAUTION: Do not put a Moodle token in this configuration. Most clients keep their configuration in
a plain-text file, and other software on your computer can read the token there.

Use the browser sign-in. Refer to [Sign in](sign-in.md).

## Command line

The same package is also a small command-line tool. Use it to add sites and sign in without an
assistant. Two sign-in methods are available only on the command line.

```text
npx moodle-study-mcp help
npx moodle-study-mcp add-site https://moodle.example.edu
npx moodle-study-mcp login
npx moodle-study-mcp status
```

When you run the command without arguments, it starts the MCP server on stdio. MCP clients use
the command in this mode. For the full list of commands, refer to
[Configuration](configuration.md#command-line).

## Uninstall

1. Remove each of your Moodle sites. This deletes their tokens from the credential store.
   - In the chat, tell your assistant: *"Remove my Moodle site"*.
   - On the command line, run `npx moodle-study-mcp remove-site <alias>` for each site.
2. Remove the extension.
   - In Claude Desktop, go to **Settings** > **Extensions**.
   - In Claude Code, run `claude mcp remove moodle`.
3. Optional: delete the configuration folder. Refer to [Configuration](configuration.md#files).
4. Optional: delete the downloaded files in `Downloads/Moodle Study`.

If you do not do step 1, the tokens stay in the credential store (macOS Keychain or Windows
Credential Manager).
