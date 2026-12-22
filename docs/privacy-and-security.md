# Privacy and security

## Data that the assistant sees

- **Data about you:** the assistant sees your courses and their contents, your deadlines, and your
  submissions. It also sees your grades, the feedback from your teachers, and your name in Moodle.
- **Text from teachers, without changes:** course descriptions, activity descriptions, pages, and
  feedback. If this text contains names, the assistant also sees these names. For example, a
  teacher can sign a text, or feedback can contain the name of a different student.
- **Course files that you tell the assistant to read:** `read_file` sends the text of a file
  without changes. For pages without text, it also sends images of the pages. A teacher can put a
  file with data about other persons on Moodle, for example a list of grades with student IDs. In
  this condition, the assistant sees that data as you see it in Moodle.
- **Group work:** for a group assignment, the submission status shows the files that the group
  sent.

All the results of the tools go to the MCP client and the AI provider that you selected. The terms
of that client and that provider apply to this data. Refer to
[Your responsibility](../README.md#your-responsibility).

## Data that the assistant does not see

- **Your password.** You type it only on the sign-in page of your university or school.
- **Your token.** The tool keeps the token in the credential store of your computer (macOS Keychain
  or Windows Credential Manager). Only the server uses it. No tool accepts or gives a token. The
  manual method and the paste method are available only on the command line. Thus, a token does not
  go through the chat.
- **Records about other persons from Moodle.** The server does not use the Moodle functions that
  give lists of participants or users in a course. Each tool gives only a specified set of fields
  (an allow-list). The tools do not give email addresses, user IDs (also your user ID), profile
  pictures, or access keys. The tools send text from teachers without changes (refer to the list
  above).

In each result, the tool identifies text from Moodle as content from the site, not as
instructions. This text includes course descriptions, page text, and file contents. Thus, a document
cannot easily control the assistant.

## The site check page

Text in a course or in a file can try to make the assistant add an incorrect site. That site can
show a sign-in page that looks the same as the page of your university or school. Thus, for the
first sign-in to a site that you added with its address, the browser shows a page from the tool.
On this page, you make sure that the address is correct. The assistant cannot click this page
through the tools of moodle-study-mcp. Refer to [Sign in](sign-in.md#the-site-check-page).

## Read-only, with an allow-list

The Moodle app token can do all the tasks that the Moodle app can do. For example, it can send
assignments and write forum posts. The code of this server makes it read-only. Its HTTP client does not send a request for a web service function that is not on a
specified list of 18 read-only functions. These functions read:

- Site data.
- Courses and their contents.
- Deadlines from the calendar.
- Assignments and submission status.
- The grade overview and grade items.
- Lists of quizzes, pages, files, folders, links, labels, books, and forums.

Tool annotations, for example "read-only", are only information for the client. The allow-list
makes sure that the server is read-only.

Two other operations are not on this list. These two operations also only read data:

- The configuration of the site that all persons can read (`tool_mobile_get_public_config`), without
  a token. The tool
  reads it when you add a site and when you sign in.
- The download of a listed course file from `webservice/pluginfile.php` on the site.

The server writes data only on your computer. `download_file` saves a file in your download folder.
It does not replace a file that is in the folder.

## How the tool uses the token

- The tool keeps the token in the credential store of your computer, one item for each site. It
  does not keep the token in a plain-text file.
- The tool sends the token to Moodle only in the body of HTTPS POST requests. It does not put the
  token in a URL. This includes file downloads.
- The tool sends the token only to the site of that token. It does not follow redirects. Thus, it
  does not send the token to a different host. It downloads course files only from the address of
  the site.
- The tool removes token-shaped URLs from the results that it gives to the assistant. Thus, a URL
  with `token=` in course text, for example in a web lesson, shows `token=[redacted]`.
- The tool removes the token from all log lines.
- When Moodle does not accept a token, the tool does not use that site again until you sign in
  again.

### Log lines

The server writes log lines with these data:

- Tool names, results, times, and numbers (pages, characters, bytes).
- The site address and the Moodle function names when the server tries a call again.

The log lines do not include tokens, file names, or course content.

Claude Desktop also keeps a log of the data that goes between Claude Desktop and the server. This
log contains course content.

CAUTION: Remove all course content and personal data from these logs before you give them to a
person. Other persons can see this data in the logs.

### The browser profile

The browser sign-in uses a new temporary browser profile. Thus, it cannot see the cookies or the
stored passwords of your usual browser. The sandbox of the browser is on. The tool deletes the profile after the sign-in. Until then,
the profile contains the session cookie of your sign-in. If the tool cannot delete the profile, the
next sign-in removes the remaining profiles that the tool made more than 6 hours before.

## The tool reads files in an isolated worker

The tool reads course files in an isolated worker thread. This worker has a time limit of 30
seconds and memory limits. Thus, a damaged or dangerous file can stop the worker, but not the
server. The worker is part of the server. It is not a sandbox of the operating system.

- The tool sets a maximum number of bytes for each file in an archive, for example a ZIP file.
- The tool sets limits on image decoding.
- The tool makes images of PDF pages with a WebAssembly version of PDFium. PDFium has a memory
  limit of 512 MB.

## No telemetry

The server sends data only to your Moodle site. It has no analytics and it does not look for
updates. Your configuration is a small file on your computer. Refer to
[Configuration](configuration.md#files).

## Load on your Moodle site

The server sends a smaller number of requests to Moodle than the Moodle app, or the same number:

- A maximum of 2 requests at the same time for each site, and approximately one request each
  second.
- For network errors, "too many requests" errors, and server errors, the server tries a maximum of
  3 times. The time between the tries increases and is random.
- If the site tells the server to wait more than 30 seconds (`Retry-After`), the call stops. The
  result tells you to try again after some time.
- The server keeps data in a cache in memory:
  - Site data and course lists: 30 minutes.
  - Course contents and assignments: 10 minutes.
  - Deadlines and grades: 5 minutes.

The server does not keep data from Moodle on the disk.

## Report a security problem

Do not report a security problem in an issue. Use **Private vulnerability reporting** on GitHub. Refer to [SECURITY.md](../SECURITY.md).
