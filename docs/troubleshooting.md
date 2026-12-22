# Troubleshooting

Find the message or the problem in the list. Each item tells you the cause and how to correct it.

## Add a site

### `… has the Moodle mobile web service disabled; this tool cannot work there.`

Your university or school stopped the service that the Moodle app uses. The tool cannot operate
without this service. Only the administrators of the site can start it again.

### `Not a valid URL. Give the site root, e.g. https://moodle.example.edu`

Give the address of the front page of the site. Use the address that your browser shows when you
open Moodle, for example `https://moodle.example.edu` or `https://campus.example.edu/moodle`.

### `Moodle site URL must use https.`

The address starts with `http://`. The tool accepts only `https://` addresses. It accepts `http://`
only for `localhost`, for tests. Give the address with `https://`.

### `A site with an http:// address (on this computer, for tests) can be added only in a terminal …`

The assistant cannot add an `http://localhost` address. In a terminal, run
`npx moodle-study-mcp add-site <url>`.

### `… says that its address is …, which is a different site. Nothing was added.`

The site that you gave tells the tool that its address is on a different host. There are two possible
causes:

- You gave a different form of the address, for example `https://example.edu` for
  `https://www.example.edu`. If the second address in the message is the address of your Moodle site,
  add that address.
- The site is not your Moodle site, but it gives the address of a different site. Do not add it.

## Sign in

### The browser shows a page about the address of the site

This is the [site check page](sign-in.md#the-site-check-page). It shows for the first sign-in to a
site that you added with its address.

1. Compare the address on the page with the address of your Moodle site.
2. If the two addresses are the same, click **Yes, continue**.
3. If the addresses are not the same, click **No, close**.

If you clicked **No, close** but the address was correct, tell your assistant to sign you in
again.

### `Could not start Google Chrome or Microsoft Edge.`

For the browser sign-in, you must have one of these browsers on your computer. Install one of them.
You can also use the [manual method or the paste method](sign-in.md#the-three-sign-in-methods) in a
terminal.

### The sign-in window does not close after you sign in

1. Do all the steps that the sign-in page shows, for example two-factor authentication or a page of
   conditions.
2. If the window does not close, close it. The sign-in stops immediately.
3. If your site has the manual method, run `npx moodle-study-mcp login --manual`.

If you do not close the window, the sign-in stops after 5 minutes.

### `Moodle showed a step after sign-in (for example a site policy or a password change), so it would not hand over the app sign-in.`

Moodle shows a step before it gives the token to the app.

1. Do that step in the browser. For example, accept the site policy or change your password.
2. Sign in again.

### `Session expired or token rejected … Log in again.`

Your token is expired, or a person stopped it. Tell your assistant: *"Sign me in to Moodle"*. You
can also run `npx moodle-study-mcp login`.

### The tool cannot use the credential store

- On macOS, make sure that your login keychain is not locked.
- On Windows, make sure that your account can use Windows Credential Manager.

The tool does not keep the token in a file as an alternative.

## Files

### `read_file` tells you that a page has no text that it can read

The page can be an image of a paper page that is too large to send. The page can also be damaged.

1. Tell your assistant to download the file with `download_file`.
2. Open the file on your computer, or drag the saved file into the chat.

### `read_file` cannot read your file

`read_file` cannot read Office formats from before 2007 (.doc, .xls, .ppt), images, or files with a
password. It also does not read files that are larger than 64 MB. Tell your assistant to download
the file with `download_file`.

## Results from the assistant

### The assistant tells you about the previous operation of the tool after an update

A chat that was open during the update keeps the previous tool descriptions. Start a new chat.

### A course or an assignment is not in the list

- **Courses:** tell your assistant to show all your courses, also courses that ended and courses
  that did not start. For example: *"List all my courses"*.
- **Assignments:** the full list of assignments does not include courses that you removed from
  view on your Moodle **Dashboard**. Tell your assistant to show the assignments of that course.
- **Deadlines:** the list does not include items that you sent or completed.

### The tool is slow, or it does not show a new change

The tool keeps results in its cache for some minutes. This decreases the load on the server of your
university or school. Tell your assistant to get the data again. Then, for that call, the tool does
not use the cache.

## Where to look

- **Claude Desktop logs:** on macOS, the logs are in `~/Library/Logs/Claude/` (`main.log`, and the
  `mcp-server-…` log for this extension). On Windows, they are in the `logs` folder of the Claude
  Desktop data folder.
- **Log lines of the server:** these lines start with `[moodle-study-mcp]`. They record tool names,
  results, times, and numbers. For a call that did not operate, the log line also gives a short
  cause, for example `tool error: file-not-listed`. It does not give file names.
- **Course content in the logs:** the `mcp-server-…` log also records all data that goes between
  Claude Desktop and the server. This includes course content.
- **Command line:** `npx moodle-study-mcp status` makes sure that your sign-in operates.
  `npx moodle-study-mcp smoke` does a read-only test of the full system and shows numbers only.

## Report a problem

If you cannot correct the problem, [open an issue](https://github.com/Sevthered/moodle-study-mcp/issues).

CAUTION: Do not put tokens, passwords, the links from the manual sign-in, logs with course content,
or data about other persons in an issue. All persons can read an issue.

To report a security problem, refer to [SECURITY.md](../SECURITY.md).
