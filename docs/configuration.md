# Configuration

Most persons do not have to read this page. Add a site and sign in. Then you can use the tool. This
page is about these subjects:

- More than one Moodle site.
- Optional values.
- Environment variables.
- The files that the tool keeps.
- The command line.

## More than one site

You can add more than one Moodle site. For example, you can add one site for each academic year,
or a school and a university.

- Each site has an **alias**. By default, the tool makes the alias from the address of the site.
  To set a different alias, use the `alias` parameter.
- One site is the **default** site.
- The tools accept an optional `site` parameter with the alias. Without `site`, the tools use the
  default site.
- Each site has its sign-in and its token.

To make a site the default site, use one of these methods:

- Tell your assistant, for example: *"Make the 2026-27 site my default"*. The assistant uses
  `add_site` with `make_default`.
- Run `npx moodle-study-mcp add-site <url> --default`.

The tool accepts only `https://` addresses. It accepts `http://` only for `localhost`, for tests, and
only when you add the site with the command line.

## Optional values

In Claude Desktop, go to **Settings** > **Extensions** > **Moodle Study (read-only)**. In other
clients, use the environment variables in the table.

| Value | Environment variable | Default | Function |
|---|---|---|---|
| **Download folder** | `MOODLE_DOWNLOAD_DIR` | `Downloads/Moodle Study` in your home folder | The folder where `download_file` saves files, with one subfolder for each course. It must be a full path to a folder that is on your computer. |
| **Largest file to download (MB)** | `MOODLE_MAX_DOWNLOAD_MB` | 100 | The largest file that `download_file` saves, from 1 MB to 500 MB. |
| **Moodle site URL** | `MOODLE_URL` | None | Use it only with a pasted token. It is the site of that token. |
| **Moodle token** | `MOODLE_TOKEN` | None | Use it only if the browser sign-in does not operate for your site. Claude Desktop keeps it in the credential store of your computer (macOS Keychain or Windows Credential Manager). |

## Environment variables

A token can come from the environment, for example from the configuration of an MCP client. The
tool uses this token **only** for the site that its URL variable gives.

| Variables | Site |
|---|---|
| `MOODLE_TOKEN` and `MOODLE_URL` | The site at `MOODLE_URL` |
| `MOODLE_TOKEN_<ALIAS>` and `MOODLE_URL_<ALIAS>` | The site at `MOODLE_URL_<ALIAS>`. Use these variables for more than one site. |

The tool uses a token from the environment before a token from the credential store. The URL must
agree with a site that you added:

- For `MOODLE_URL`, `list_sites` tells you if the URL does not agree.
- For `MOODLE_URL_<ALIAS>`, the tool writes a warning to the log.

CAUTION: Do not put a token in the configuration of an MCP client if you can use the credential
store. Most MCP clients keep their configuration, with the environment variables, in a plain-text
file. All software that can read that file can read the token.

The browser sign-in and the token field of Claude Desktop keep the token in the credential store.

These variables are also available:

| Variable | Function |
|---|---|
| `MOODLE_STUDY_CONFIG_DIR` | Use a different configuration folder, for example for tests. |
| `MOODLE_STUDY_BROWSER` | The path to Chrome or Edge for the browser sign-in. Use it if the tool cannot find the browser. |
| `MOODLE_STUDY_LOG` | The log level: `debug`, `info` (default), `warn`, or `error`. |

## Files

The tool keeps only one file, `sites.json`. This file contains these items:

- The sites that you added.
- Their aliases.
- The default site.
- The sign-in methods of each site.
- The time of the first sign-in to each site. After this time, the browser does not show the site
  check page for that site.

This file contains no token or password.

| System | Folder |
|---|---|
| macOS | `~/Library/Application Support/moodle-study-mcp/` |
| Windows | `%USERPROFILE%\.moodle-study-mcp\` |

On Windows, the folder is not in `%APPDATA%`. Claude Desktop is an MSIX app on Windows. Windows
keeps the `AppData` files of these apps in a different location. Thus, the command line cannot see the
sites that you added in Claude Desktop if the folder is in `%APPDATA%`.

The tokens are not in this folder. The tool keeps them in the credential store of your computer.
Refer to [Sign in](sign-in.md#where-the-tool-keeps-the-token).

## Command line

```text
moodle-study-mcp                      start the MCP server on stdio (MCP clients use this)
moodle-study-mcp add-site <url> [--alias A] [--default]
moodle-study-mcp add-site --preset <id> [--year 2026-27] [--default]
moodle-study-mcp sites                show the sites that you added
moodle-study-mcp login [--site A]     sign in through your browser (Chrome or Edge)
moodle-study-mcp login --manual [--site A]
                                      sign in with a browser and paste the app link here
moodle-study-mcp login --paste [--site A]
                                      paste a token from the Moodle Security keys page
moodle-study-mcp status [--site A]    make sure that the stored sign-in operates
moodle-study-mcp logout [--site A]    delete the stored token from this computer
moodle-study-mcp remove-site <A>
moodle-study-mcp smoke [--site A] [--shape]
                                      read-only test of the full system (shows numbers only)
                                      --shape shows the shape of the site as JSON (numbers, no names)
```

To run a command, use `npx moodle-study-mcp <command>`. You can also install the tool for all
folders with `npm install -g moodle-study-mcp`.
