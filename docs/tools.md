# Tools

You don't call these yourself: your assistant picks them. This page is for knowing what it can and
cannot do. Tools work on one site per call: they take an optional `site` (an alias from
`list_sites`) and otherwise use the default site. `remove_site` needs the alias; `add_site` creates
one.

The course, deadline, assignment and grade tools also take `refresh: true`, which skips the
[cache](privacy-and-security.md#load-on-your-moodle) for that call.

Tools that work on one course take `course`: the course's id or part of its name ("algebra").
When several courses match, or none does, the reply lists the candidates.

Moodle identifies each activity or resource in a course by a number, its **cmid** (course module
id). The tools list it next to every item, and the assistant uses it to ask for that item.

## Sites and sign-in

| Tool | What it does | Arguments |
|---|---|---|
| `list_sites` | Configured sites, the default one, and whether each is signed in (and as whom). | — |
| `add_site` | Adds a site by URL, or by preset. Checks the site has the Moodle mobile web service. Stores no secret. | `url` or `preset` (+ `year`), `alias`, `make_default` |
| `remove_site` | Removes a site and deletes its token from this computer. | `site` |
| `login` | Opens Chrome or Edge at the site's login page and waits (up to 5 minutes) while you sign in. | `site` |
| `auth_status` | Checks the stored token against Moodle. | `site` |
| `logout` | Deletes the stored token from this computer. | `site` |

See [Sign in](sign-in.md) for the methods behind `login`.

## Courses, deadlines, assignments, grades

| Tool | What it does | Arguments |
|---|---|---|
| `list_courses` | Courses you are enrolled in. | `status`: `current` (default), `past`, `future`, `all`; `query` filters by name |
| `get_course_contents` | Without `section`: an outline of every section with its activities (id, type, name, dates, done or not). With `section`: that section in full. | `course`, `section`, `include_files` |
| `get_course_item` | One activity or resource in full: description, dates, completion, files, a page's text, a link's address, quiz timing and attempts, an assignment's due and cut-off dates. | `cmid` |
| `get_upcoming_deadlines` | What you still have to do, soonest first: assignment due dates, quiz closing times and other deadlines from Moodle's timeline. Items already submitted or completed drop off. | `days` (default 14, up to 366), `course`, `include_overdue` (last 30 days, default on) |
| `list_assignments` | Assignments in your current courses, sorted by due date, with the start of their instructions. | `course` |
| `get_submission_status` | Your own submission for one assignment: status, files and text handed in, grade and feedback once released, and what you can still do. | `assignment_id` or `cmid` |
| `get_grades` | Without `course`: the course total of every course. With it: every grade item, with range, percentage, weight and feedback. | `course` |

## Course files

Files are found only through Moodle's own listings (`get_course_item`, `get_submission_status`, or
`get_course_contents` with `include_files`). Each listed file has an **area**: `content` (the
resource or folder itself), `intro` (attached to a description), `submission` (what you handed in)
or `feedback` (from the teacher).

### `read_file`

Returns the text of one file, a window at a time, so long files don't flood the chat.

| Format | Comes back as |
|---|---|
| PDF | Pages. A scanned page, or a page whose text cannot be extracted, comes back as an image. |
| PowerPoint (.pptx) | Slides, with speaker notes. A slide with only pictures comes back as its largest picture. |
| Excel (.xlsx) | Parts of up to 200 rows of one sheet, as a table. |
| Word (.docx) | Sections of about 4,000 characters, with headings, lists and tables. |
| Text and code | Sections (CSV, LaTeX, MATLAB, Python, …). |
| ZIP | The list of files inside. |

- **Arguments:** `cmid`, `file` (exactly as listed), `area`, then `pages` (like `"5"` or `"5-12"`),
  `offset` and `max_chars` (2,000–80,000, default 40,000) to page through it. Every reply starts
  with a line that says which pages came back and gives the exact calls for the rest, sized so the
  assistant can ask for all of them at once.
- **Every page is accounted for.** Pages without text are marked (blank, scanned, unreadable,
  damaged), never skipped silently.
- **Images:** up to three per call, each a JPEG of at most 180 KB. Pages whose image turns out
  unusable do not use up one of the three.
- **Limits:** files up to 64 MB; up to about 2 million characters of text per file. Reading runs in
  a separate worker with time (30 seconds) and memory limits, so a broken or hostile file cannot
  hang or crash the server.
- **Not readable:** old Office formats (.doc, .xls, .ppt), images, password-protected files. Use
  `download_file` and open those on your computer.
- The text is cached for 10 minutes, so paging through a file downloads it once.

### `download_file`

Saves up to 10 named files per call to your computer, by default in `Downloads/Moodle Study/<course>/` (the folder can
be changed in [Configuration](configuration.md#settings)), and says where. It never overwrites a
file: asking again for the same, unchanged file reports the existing copy; if a different file with
that name is already there, the new one is saved as `name (1).ext`. Saved files get the usual
"downloaded from the internet" mark (macOS quarantine, Windows Zone.Identifier), so your system
treats them like any other download. Each file is named exactly as Moodle lists it; there is no
"whole course" or wildcard mode. The reply has one line per file, and a file that fails does not
stop the others. The size limit is 100 MB per file by default, adjustable from 1 to 500 MB, and one
call saves at most 500 MB.

The file is on your computer only. To have the assistant read a format `read_file` doesn't handle,
drag the saved file into the chat yourself.
