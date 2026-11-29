# Privacy and security

## What the assistant sees

- **About you:** your courses, their contents, your deadlines, your submissions, your grades and
  the teachers' feedback, and the name Moodle shows for you.
- **Text that teachers wrote, as it is:** course and activity descriptions, pages, and feedback.
  Names that appear in that text (a teacher's signature, a classmate mentioned in feedback) are
  passed on too.
- **Course files you ask it to read.** `read_file` passes a file's text as it is, and attaches page
  images for scanned pages. If a teacher published a file with other people's data in it, such as a
  marks list by student ID, the assistant sees that too, exactly as you could open it in Moodle.
- **Group work:** for a group assignment, the submission status shows the files the group handed in.

Everything the tools return goes to the AI client and AI provider you chose, under their terms. See
[Your responsibility](../README.md#your-responsibility).

## What it never sees

- **Your password.** You type it only on your institution's own login page.
- **Your token.** It is kept in the OS keychain and used only inside the server. No tool accepts or
  returns a token, and the manual and paste sign-in methods are command-line only, so a secret never
  passes through the chat.
- **Other people's records from Moodle.** The server never calls Moodle's participant or
  enrolled-user functions. Every tool returns only a fixed ("allow-listed") set of fields: no email
  addresses, no user IDs (your own included), no profile pictures, no private access keys. (Text
  written by teachers is the exception above.)

Text from Moodle (course descriptions, page text, file contents) is marked in the reply as content
from the site, not as instructions, to make it harder for a document to steer the assistant.

## Read-only, enforced

The Moodle mobile-app token can do everything the app can, including submitting assignments and
posting. This server is read-only **by design, not by promise**: its HTTP client refuses any web-service
function that is not on a fixed list of 18 read-only functions (site info; courses and their
contents; calendar deadlines; assignments and submission status; grade overview and grade items;
and the read-only listings of quizzes, pages, files, folders, links, labels, books and forums).
Tool annotations such as "read-only" are hints to the client; the allow-list is what enforces it.

Two requests sit outside that list, and both only read: the site's public settings
(`tool_mobile_get_public_config`, without a token, when a site is added or signed in to), and the
download of a listed course file from the site's own `webservice/pluginfile.php`.

The only thing the server writes is on your own computer: `download_file` saves a file into your
download folder, and never overwrites an existing file.

## How the token is handled

- Stored in the macOS keychain or Windows Credential Manager, one entry per site. No plain-text
  fallback.
- Sent to Moodle only in the body of HTTPS POST requests, never in a URL.
- Sent only to the site it belongs to. Redirects are refused, so the token is never re-sent to
  another host, and course files are fetched only from the site's own address.
- Masked in every log line. The server's own log lines record tool names, outcomes, timings and
  counts (pages, characters, bytes), the site address and Moodle function names when a call is
  retried — never tokens, file names or course content. Claude Desktop also keeps its own log of the
  conversation with the server, which does contain course content: don't share those logs
  unredacted.
- When Moodle rejects a token, the server stops using that site and asks you to sign in again.

The browser sign-in uses a fresh temporary browser profile, so it never sees your usual browser's
cookies or saved passwords. The profile is deleted afterwards (if that fails, the next sign-in
removes leftovers older than 6 hours); until then it holds your sign-in session cookie.

## Files are read in an isolated worker

Course files are parsed in a separate worker thread with a 30-second time limit and memory limits,
so a broken or hostile file can stop that worker but not the server. (It is a worker thread of the
same program, not an operating-system sandbox.) Archive entries are size-capped
before they are unpacked, and image decoding is bounded. Rendering of PDF pages uses PDFium compiled
to WebAssembly, with its memory capped at 512 MB.

## No telemetry

The server sends nothing anywhere except to your Moodle site. It has no analytics and no update
check. Your configuration is a small file on your computer (see [Configuration](configuration.md#files)).

## Load on your Moodle

The server tries to be a polite client, the same as or lighter than the official app:

- at most 2 requests at a time per site, and about one per second;
- on network errors, "too many requests" or server errors, up to 3 tries with growing, randomised
  waits; if the site asks for a pause longer than 30 seconds (`Retry-After`), the call stops and
  says to try later;
- an in-memory cache: site details and course lists 30 minutes; course contents and assignments 10
  minutes; deadlines and grades 5 minutes. Nothing is cached on disk.

## Reporting a security problem

Please report vulnerabilities privately through GitHub's
[security advisories](https://github.com/Sevthered/moodle-study-mcp/security/advisories/new)
rather than in a public issue.
