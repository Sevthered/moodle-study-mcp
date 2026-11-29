# Configuration

Most people need none of this: add a site, sign in, done. This page covers several sites, the
optional settings, environment variables, and where things are stored.

## Several sites

You can add as many Moodle sites as you like, for example one per academic year, or a school and a
university. Each site has an **alias** (by default taken from its address; set your own with
`alias`) and one site is the **default**.

- The tools take an optional `site` with the alias; without it, the default site is used.
- *"Make the 2026-27 site my default"* → `add_site` with `make_default`, or
  `npx moodle-study-mcp add-site <url> --default`.
- Each site has its own sign-in and its own token.

Only `https://` addresses are accepted (plain `http://` only for `localhost`, for testing).

## Settings

In Claude Desktop: Settings → Extensions → Moodle Study (read-only). Elsewhere, the same settings are
environment variables (next section).

| Setting | Environment variable | Default | Meaning |
|---|---|---|---|
| Download folder | `MOODLE_DOWNLOAD_DIR` | `Downloads/Moodle Study` in your home folder | Where `download_file` saves files, one subfolder per course. Must be an absolute path to an existing folder. |
| Maximum download size | `MOODLE_MAX_DOWNLOAD_MB` | 100 | Largest file `download_file` saves, 1–500 MB. |
| Moodle site URL | `MOODLE_URL` | — | Only with a pasted token: the site that token belongs to. |
| Moodle token | `MOODLE_TOKEN` | — | Only if browser sign-in does not work for your site. Claude Desktop keeps it in your keychain. |

## Environment variables

A token can come from the environment instead of the keychain, for example from an MCP client's
configuration. The token is used **only** for the site its URL variable names:

| Variables | Used for |
|---|---|
| `MOODLE_TOKEN` + `MOODLE_URL` | the site at `MOODLE_URL` |
| `MOODLE_TOKEN_<ALIAS>` + `MOODLE_URL_<ALIAS>` | the site at `MOODLE_URL_<ALIAS>`, for several sites |

A token from the environment takes precedence over the keychain. The URL must match a site you have
added: for `MOODLE_URL`, `list_sites` tells you when it does not; for `MOODLE_URL_<ALIAS>`, a warning
goes to the log.

**Plain text warning:** most MCP clients keep their configuration, environment variables included,
in a plain-text file. A token put there is readable by anything that can read that file. The
keychain (browser sign-in, or Claude Desktop's token setting) is safer.

Other variables:

| Variable | Meaning |
|---|---|
| `MOODLE_STUDY_CONFIG_DIR` | Use another configuration folder (handy for testing). |
| `MOODLE_STUDY_BROWSER` | Path to the Chrome or Edge program to use for browser sign-in, if it is not found on its own. |
| `MOODLE_STUDY_LOG` | Log level: `debug`, `info` (default), `warn` or `error`. |

## Files

The only file the tool keeps is `sites.json`: the sites you added, their aliases, the default, and
which sign-in methods each supports. It holds no secret.

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/moodle-study-mcp/` |
| Windows | `%USERPROFILE%\.moodle-study-mcp\` |

On Windows the folder is deliberately outside `%APPDATA%`: Claude Desktop is an MSIX app there, and
Windows redirects such apps' `AppData` writes to a private copy, which would hide the sites added in
Claude Desktop from the command line.

Tokens are not in this folder; they are in your keychain (see [Sign in](sign-in.md#where-the-token-is-kept)).

## Command line

```text
moodle-study-mcp                      start the MCP server on stdio (what MCP clients run)
moodle-study-mcp add-site <url> [--alias A] [--default]
moodle-study-mcp add-site --preset <id> [--year 2026-27] [--default]
moodle-study-mcp sites                list configured sites
moodle-study-mcp login [--site A]     sign in through your browser (Chrome or Edge)
moodle-study-mcp login --manual [--site A]
                                      sign in in any browser and paste the app link here
moodle-study-mcp login --paste [--site A]
                                      paste a token from Moodle's Security keys page
moodle-study-mcp status [--site A]    check the stored sign-in
moodle-study-mcp logout [--site A]    delete the stored token from this computer
moodle-study-mcp remove-site <A>
moodle-study-mcp smoke [--site A]     read-only end-to-end check (prints counts only)
```

Run it with `npx moodle-study-mcp …`, or install it globally with `npm install -g moodle-study-mcp`.
