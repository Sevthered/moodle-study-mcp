# Contributing

This page is for persons who want to change the code or the documentation of moodle-study-mcp.
If you only want to use the tool, read the [README](README.md).

CAUTION: Do not put tokens, passwords, or course content in an issue or a pull request. All persons
can read issues and pull requests.

To report a security problem, refer to [SECURITY.md](SECURITY.md). Do not report it in an issue.

Be respectful. The maintainer can close or lock any issue or pull request that is not.

## Build and test

You must have Node.js 22.13 or newer to build the server. To run the tests, you must have Node.js
22.18 or newer. The tests use Google Chrome for one sign-in test. If Chrome is not on your
computer, the tests do not do that sign-in test.

1. Install the dependencies:

   ```bash
   npm ci
   ```

2. Build the server:

   ```bash
   npm run build
   ```

3. Show the commands of the command-line tool:

   ```bash
   node dist/index.js help
   ```

4. Before you push a change, run all the checks:

   ```bash
   npm run ci
   ```

`npm run ci` does a clean install, the type check, the tests, the bundle, and a test of the bundle.
It also looks for tokens in the changes that you added with `git add`. It does not do the Windows bundle check. GitHub Actions does
that check on pull requests.

These commands are also available:

| Command | Function |
|---|---|
| `npm run typecheck` | Does only the type check. |
| `npm test` | Runs only the tests (vitest). |
| `npm run pack:mcpb` | Builds `release/moodle-study-mcp-<version>.mcpb`. |
| `npx @modelcontextprotocol/inspector node dist/index.js` | Opens the MCP Inspector for manual tests of the protocol. |

To keep your test sites and your usual sites in different folders, set `MOODLE_STUDY_CONFIG_DIR`
to a temporary folder.

## Rules for all changes

- **Read-only.** The HTTP client has an allow-list of Moodle functions that only read data
  (`src/moodle/allowlist.ts`). Do not add a function that writes data. Add a function only when a
  tool must have it.
- **No tokens or passwords in the chat, in logs, or in tests.** No tool accepts or gives a token or
  a `moodlemobile://` URL. Do not print or log a token or a password. Use only test tokens in tests.
- **Anonymized test data only.** Write all test data. Do not copy names, email addresses, user IDs,
  course content, or tokens from persons or from Moodle sites.
- **No personal data in tool results.** Each tool gives only the fields on its allow-list. Do not
  use Moodle functions that give lists of participants or users in a course. Do not give email
  addresses, user IDs, profile pictures, or access keys.
- **stdout is for the MCP protocol only.** Write log lines to stderr.
- **English only.** Write code, comments, documentation, commit messages, and issues in English.

The project has no lint or format tools.

## Dependencies

The project has one lockfile, `npm-shrinkwrap.json`. `npm ci` installs the dependencies from this
file. npm also puts this file in the npm package. Thus, `npx` installs the same dependencies that
the tests used.

1. To add or update a dependency, run `npm install <package>@<version>`. npm then updates
   `npm-shrinkwrap.json`.
2. Commit `npm-shrinkwrap.json` together with `package.json`.

- Do not change `npm-shrinkwrap.json` with a text editor.
- Do not add a `package-lock.json` file. `npm run ci` stops if this file is in the project.
- Dependabot sends dependency updates as pull requests. CI tests each pull request.

## Releases

Only the maintainer makes releases. GitHub Actions builds and publishes each release.

1. Set the same version in `package.json`, `npm-shrinkwrap.json`, `manifest.json`, and `src/server.ts`.
2. Add the changes to `CHANGELOG.md`.
3. Run `npm run ci`.
4. Push the commit and a tag `vX.Y.Z` (or `vX.Y.Z-rc.N` for a release candidate).
5. Wait for the `release` workflow. It runs all the CI jobs and makes a draft release with the
   tested `.mcpb` file and `SHA256SUMS`.
6. Examine the draft and write its release notes.
7. Publish the draft. The `npm-publish` workflow then stages the npm package. A release candidate
   gets the npm tag `next`. A release gets the npm tag `latest`.
8. Approve the staged package with your 2FA code. Nothing is public on npm until you do:

   ```sh
   npm stage list moodle-study-mcp
   npm stage approve <stage-id>
   ```

CAUTION: Do not run `npm publish` on your computer. The workflow removes the development
dependencies from `npm-shrinkwrap.json` before it publishes. Without this step, `npx` installs
about 1 GB of development tools.

## Write the documentation

The user documentation is for students who do not know much about software or AI. Write it in
ASD-STE100 Simplified Technical English (STE).

### Writing rules

- Use only approved STE words with their approved meanings, the technical names, and the words in
  the [project word list](#project-word-list).
- In a procedure, write a maximum of 20 words in each sentence. In other text, write a maximum of
  25 words in each sentence.
- Write one instruction in each step. Start each step with a verb, for example: "Click **Install**."
- Use the active voice.
- Do not use contractions or semicolons.
- Write full sentences in usual text. Do not remove articles or other short words.
- Write a maximum of six sentences in each paragraph.
- Use a vertical list for a series of items.
- Write a safety instruction as "CAUTION: *command*. *risk or result*." Use "WARNING" only for a
  risk of injury, which does not apply to this tool.
- Use American English spelling.
- Do not change the names of software, files, commands, tools, and parameters. Put them in code
  format. Put labels from a screen in bold, for example **Yes, continue**.
- Do not change the MIT license text or the Moodle trademark line.

### One name for each item

| Item | Name to use | Do not use |
|---|---|---|
| The code that lets the tool read Moodle for you | token | key, secret (the Moodle page is **Security keys**) |
| To start a session | sign in (verb), sign-in (noun) | log in, login (the tool name `login` stays as code) |
| The AI software that the student writes to | assistant | AI, Claude, model, chatbot |
| The company that gets the data | AI provider | AI service |
| A Moodle installation | Moodle site (first time in a section), then site | Moodle instance, platform |
| The part of the operating system that keeps passwords and tokens | credential store (on each page, one time: macOS Keychain, Windows Credential Manager) | keychain, vault |

Use "Claude Desktop" or "Claude Code" only in steps that apply only to those apps.

### Project word list

STE lets you use technical verbs and technical nouns from your subject (rules 1.5 and 1.12). This
project uses these words:

| Word | Type | Meaning in this project |
|---|---|---|
| build | verb | Make the server from the source code |
| click | verb | Push a button on the screen with the mouse |
| copy | verb | Put text on the clipboard |
| delete | verb | Remove a file or a stored item from the computer |
| download | verb | Get a file from a server and save it on the computer |
| drag | verb | Move an item on the screen with the mouse |
| install | verb | Put software on the computer |
| paste | verb | Put text from the clipboard |
| print | verb | Show text in the terminal |
| run | verb | Start a command |
| save | verb | Keep a file on the computer |
| sign in | verb | Start to use your account on a site |
| sign out | verb | Stop a session with a site |
| uninstall | verb | Remove software from the computer |
| update | verb | Install a newer version |
| assistant | noun | The AI software that the student writes to |
| AI provider | noun | The company that operates the AI model |
| alias | noun | A short name for a site |
| browser | noun | Google Chrome, Microsoft Edge, or a different web browser |
| credential store | noun | macOS Keychain or Windows Credential Manager |
| extension | noun | The tool as installed in Claude Desktop |
| folder | noun | A directory on the computer |
| preset | noun | Built-in data for the sites of one university or school |
| site | noun | One Moodle installation, with its address |
| token | noun | The key that the Moodle app uses to read Moodle for the student |

Other nouns that are names of items in the computer field or in Moodle are also technical nouns.
Examples are course, assignment, grade, file, page, chat, window, and password.
