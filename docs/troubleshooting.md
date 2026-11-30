# Troubleshooting

**"… has the Moodle mobile web service disabled; this tool cannot work there."**
Your institution has turned off the service the official Moodle app uses, and this tool needs it.
Only the site's administrators can turn it on.

**"Not a valid URL."** Give the address of the site's front page, as it appears in your browser
when you open Moodle, for example `https://moodle.example.edu` or
`https://campus.example.edu/moodle`. Only `https://` addresses are accepted.

**"Could not start Google Chrome or Microsoft Edge."** The browser sign-in needs one of them
installed. Install either, or use the [manual or paste method](sign-in.md#the-three-sign-in-methods)
from a terminal.

**The sign-in window doesn't close after I log in.** Finish every step your institution asks for
(two-factor, consent pages). If it still stays open, close it: the sign-in then stops at once
(otherwise it gives up after 5 minutes). Then try `npx moodle-study-mcp login --manual`, if your
site offers it.

**"Moodle showed a step after sign-in (for example a site policy or a password change), so it would
not hand over the app sign-in."** Moodle asked for something before it would let the app in. Finish
that step in the browser (accept the policy, change the password), then sign in again.

**"Session expired or token rejected … Log in again."** Your token expired or was revoked. Ask
*"Sign me in to Moodle"* again, or run `npx moodle-study-mcp login`.

**The keychain can't be used.** On macOS, make sure your login keychain is unlocked; on Windows,
that Credential Manager is available to your account. The tool never falls back to storing the
token in a file.

**`read_file` says a page has no readable text.** It may be a scanned page that is too large to
send as an image, or damaged. Use `download_file` and open the file on your computer, or drag the
saved file into the chat.

**`read_file` can't read my file.** Old Office formats (.doc, .xls, .ppt), images and
password-protected files are not supported, and files over 64 MB are refused. Use `download_file`.

**Claude still describes an old behaviour after an update.** A chat that was open during the update
keeps the old tool descriptions. Start a new chat.

**A course or assignment is missing.**
- Courses: ask for past or future courses too (*"list all my courses"*).
- Assignments: courses you hid on your Moodle Dashboard are left out of the overall list; ask for
  that course's assignments specifically.
- Deadlines: items you already submitted or completed drop off the list.

**It's slow, or shows something that changed a minute ago.** Answers are cached for a few minutes
to spare your institution's server. Ask the assistant to refresh, which bypasses the cache for that
call.

## Where to look

- Claude Desktop logs: `~/Library/Logs/Claude/` on macOS (`main.log`, and the `mcp-server-…` log
  for this extension); on Windows, the `logs` folder of Claude Desktop's data folder. The server's
  own lines start with `[moodle-study-mcp]` and record tool names, outcomes, timings and counts;
  a failed call adds a short reason such as `tool error: file-not-listed`, never a file name.
  The `mcp-server-…` log also holds the conversation with the server, course content included.
- `npx moodle-study-mcp status` checks your sign-in; `npx moodle-study-mcp smoke` runs a read-only
  end-to-end check that prints counts only.

Still stuck? [Open an issue](https://github.com/Sevthered/moodle-study-mcp/issues). Don't paste
tokens, the links from the manual sign-in, unredacted logs, or other people's data into it.
