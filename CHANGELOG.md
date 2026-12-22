# Changelog

This file gives the changes that students and contributors can see. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the versions follow
[Semantic Versioning](https://semver.org/).

## [1.0.2] - 2026-12-22

### Security

- A site that you added could send you to the sign-in page of a different Moodle site and then receive
  the token of that site. For this, you had to add the dangerous site and confirm its address first.
  Now the browser sign-in uses a token only if the site that you added gave it. For the manual method,
  the terminal tells you how to make sure of this.
- The browser for the sign-in started without the Chrome sandbox. Now the sandbox is on.
- `add_site` could change the entry of a site that you added before, if the assistant added a different
  site that gave the address of the first site as its own. The token did not go to the different site.
  Now the tool adds a site only if the site gives the address that you gave, or an address below it.
- The assistant can no longer add an `http://localhost` address. Use the command line for these
  addresses.

### Fixed

- When you add a site from a preset again with its address, the site keeps the preset and its sign-in
  methods.

## [1.0.1] - 2026-12-01

### Fixed

- On sites that let only the Moodle app sign in, the server could stop when you closed the browser
  window or cancelled the sign-in in its first seconds.
- On these sites, a slow answer from Moodle at the start of the sign-in no longer holds up the
  sign-in for 30 seconds. The browser opens the sign-in page after a maximum of 10 seconds. When you
  cancel the sign-in or close the window, the sign-in stops immediately.

## [1.0.0] - 2026-12-01

The first public release. It is the same as 1.0.0-rc.2; the release candidates below list the
changes.

## [1.0.0-rc.2] - 2026-12-01

### Fixed

- The npm package installed the development tools of this project too (about 1 GB). This version installs
  only the 21 packages that the tool uses.

## [1.0.0-rc.1] - 2026-12-01

The first release candidate of the first public release (1.0.0).

### Added

- Read-only access to a student's Moodle for an assistant, through the Model Context Protocol (MCP).
  The tool sends only the read-only functions in its allow-list.
- Study tools: `list_courses`, `get_course_contents`, `get_course_item`, `get_upcoming_deadlines`,
  `list_assignments`, `get_submission_status` and `get_grades`.
- File tools: `read_file` gives the text of PDF, Word, PowerPoint, Excel and text files, page by
  page. `download_file` saves up to 10 course files in one call.
- Sign-in through the browser, with the token kept in the credential store (macOS Keychain or
  Windows Credential Manager). The first sign-in to a site that you added by its address shows a
  site check page in the browser.
- More than one Moodle site, with a default site. A preset for the UAB e-aules sites.
- A `.mcpb` file for Claude Desktop on macOS and Windows, and the npm package for `npx`.
