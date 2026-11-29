# Sign in

moodle-study-mcp talks to Moodle with the same kind of token the official Moodle app uses (the
"Moodle mobile web service"). You get that token by signing in; you never give your password to the
tool or to the AI.

## Add your site first

Add each Moodle site once, by the address you open it at:

- Ask your assistant: *"Add my Moodle site https://moodle.example.edu"*
- or run `npx moodle-study-mcp add-site https://moodle.example.edu`

The tool checks that the site has the mobile web service turned on, and reads from the site's
public settings which sign-in methods it can offer. It stores no secret at this point.

Some institutions have a **preset** that fills in the address, useful when there is one Moodle site
per academic year: `add-site --preset <id> --year 2026-27` (the year defaults to the current one).
The list of presets is in `npx moodle-study-mcp help`.

## The three sign-in methods

| Method | Where | When to use it |
|---|---|---|
| **Browser** | `login` tool, or `npx moodle-study-mcp login` | The normal way. Works with single sign-on and two-factor authentication. |
| **Manual** | `npx moodle-study-mcp login --manual` | When the browser method cannot start Chrome or Edge, or is blocked on your computer. |
| **Paste a token** | `npx moodle-study-mcp login --paste`, or the token field in the Claude Desktop settings | When your site shows a *Security keys* page and the other methods do not work. |

Which methods a site offers depends on how it is set up. `list_sites` and the `add_site` reply show
them. The manual and paste methods are deliberately **not** available as AI tools: they involve
copying a secret, and secrets never pass through the chat.

### Browser

The `login` tool (or `npx moodle-study-mcp login`) opens Google Chrome or Microsoft Edge on your
screen, with a fresh temporary profile: it cannot see your usual browser's cookies, passwords or
history. The profile is deleted afterwards; if that fails (on Windows a file can still be in use),
the next sign-in cleans up leftover profiles older than 6 hours. The window shows your institution's normal login
page. Sign in as usual, including any two-factor step; the tool waits up to 5 minutes. When Moodle
hands over the app token, the tool keeps it and closes the window.

### Manual

For sites whose public settings allow it:

1. Run `npx moodle-study-mcp login --manual`. It prints a link.
2. Open the link in any browser and sign in.
3. On the page that says the app is launching, right-click **Click here to launch the app** and
   copy the link address.
4. Paste it into the terminal (the input is hidden).

The tool checks that the link belongs to the request it printed and to your site before keeping the
token.

Sites whose app sign-in is set to "via the app" (the login form shown inside the app) accept this
only right after a fresh login, which only the browser method can arrange; for them the manual
method is not offered.

### Paste a token

If your Moodle shows **Preferences → Security keys** with a key for the *Moodle mobile web
service*, copy that key and either:

- run `npx moodle-study-mcp login --paste` and paste it (the input is hidden), or
- in Claude Desktop, put the site address and the key in the extension's settings (Claude Desktop
  keeps the key in your OS keychain), then add that same site with `add_site` if you haven't yet.

Many institutions hide the Security keys page from students; then use one of the other methods.

## Where the token is kept

- **macOS:** the login keychain (Keychain Access), service `moodle-study-mcp`, one item per site.
- **Windows:** Windows Credential Manager, one entry per site. Windows does not let the tool choose
  how the entry persists, so with a roaming profile it may roam to other computers you sign in to.
- **From the environment:** a token can also be given as an environment variable, for example in an
  MCP client's configuration. Most clients keep that configuration in a plain-text file, so prefer
  the keychain. See [Configuration](configuration.md#environment-variables).

There is no plain-text fallback: if the keychain cannot be used, the tool says so instead of writing
the token to a file. The token is never shown to the AI, never printed and never logged.

## Check, sign out, remove

- `auth_status` (or `npx moodle-study-mcp status`) checks the stored token against Moodle.
- `logout` (or `npx moodle-study-mcp logout`) deletes the token from the keychain. A token given
  through the environment is not touched: remove it from your client's configuration yourself. The
  token itself stays valid on Moodle until it expires. To cancel it sooner, use **Reset** on your
  Moodle's Preferences → Security keys page if your site shows it; otherwise ask the site's
  administrators.
- `remove_site` (or `npx moodle-study-mcp remove-site <alias>`) removes the site and deletes its
  token.

## When the token expires

Tokens expire after a time set by your institution. When Moodle rejects a token, the tool stops
using that site and asks you to sign in again. It never retries with a rejected token.
