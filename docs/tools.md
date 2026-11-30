# Tools

You do not use these tools. Your assistant selects them. This page tells you the tasks
that the assistant can do and the tasks that it cannot do.

## Parameters that many tools use

- **`site`:** each tool operates on one Moodle site for each call. Most tools accept an optional
  `site` parameter, which is an alias from `list_sites`. Without `site`, a tool uses the default
  site. `remove_site` must have the alias. `add_site` makes a new alias.
- **`refresh`:** these tools accept `refresh: true`: `list_courses`, `get_course_contents`,
  `get_course_item`, `get_upcoming_deadlines`, `list_assignments`, `get_submission_status`, and
  `get_grades`. With `refresh: true`, the tool does not use the
  [cache](privacy-and-security.md#load-on-your-moodle-site) for that call.
- **`course`:** tools that operate on one course accept the ID of the course or a part of its name,
  for example "algebra". If more than one course agrees with the name, or no course agrees, the
  result shows a list of possible courses.
- **`cmid`:** Moodle gives a number to each activity or resource in a course. This number is the
  **cmid** (course module ID). The tools show the cmid of each item. The assistant uses it to get
  that item.

## Sites and sign-in

| Tool | Function | Parameters |
|---|---|---|
| `list_sites` | Shows the sites that you added and the default site. For each site, it shows if you are signed in, and with which name. | None |
| `add_site` | Adds a site with its URL or with a preset. Makes sure that the site has the Moodle mobile web service on. Keeps no token. | `url` or `preset` (with `year`), `alias`, `make_default` |
| `remove_site` | Removes a site and deletes its token from this computer. | `site` |
| `login` | Opens Chrome or Edge on the sign-in page of the site. Waits for a maximum of 5 minutes while you sign in. | `site` |
| `auth_status` | Sends the stored token to Moodle to make sure that it operates. | `site` |
| `logout` | Deletes the stored token from this computer. | `site` |

For the sign-in methods and the site check page, refer to [Sign in](sign-in.md).

## Courses, deadlines, assignments, and grades

| Tool | Function | Parameters |
|---|---|---|
| `list_courses` | Shows the courses that you are in. | `status`: `current` (default), `past`, `future`, or `all`. `query` shows only courses with this text in their name. |
| `get_course_contents` | Without `section`: an outline of all sections and their activities (ID, type, name, dates, and if you completed them). With `section`: all of that section. | `course`, `section`, `include_files` |
| `get_course_item` | One activity or resource in full. The result includes the description, dates, completion, and files. It also includes the text of a page, the address of a link, quiz times and attempts, and assignment due dates and cut-off dates. | `cmid` |
| `get_upcoming_deadlines` | The tasks that you must do, with the nearest date first. These include assignment due dates, quiz close times, and other deadlines from the Moodle timeline. Items that you sent or completed are not in the list. | `days` (default 14, maximum 366), `course`, `include_overdue` (the last 30 days, default on) |
| `list_assignments` | The assignments in the courses that are in progress, in the sequence of their due dates, with the start of their instructions. | `course` |
| `get_submission_status` | Your submission for one assignment. The result shows its status and the files and text that you sent. It shows the grade and feedback when the teacher releases them. It also shows the tasks that you can do at this time. | `assignment_id` or `cmid` |
| `get_grades` | Without `course`: the total grade of each course. With `course`: all grade items, with range, percentage, weight, and feedback. | `course` |

## Course files

The tools find files only in the lists that Moodle gives: `get_course_item`,
`get_submission_status`, or `get_course_contents` with `include_files`. Each file in these lists has
an **area**:

| Area | Files |
|---|---|
| `content` | The resource or the folder |
| `intro` | Files attached to a description |
| `submission` | The files that you sent |
| `feedback` | Files from the teacher |

### `read_file`

`read_file` gives the text of one file, one part at a time. Thus, a long file does not fill the
chat.

| Format | Result |
|---|---|
| PDF | Pages. If the tool cannot get the text of a page, the page comes as an image. |
| PowerPoint (.pptx) | Slides, with speaker notes. If a slide has only pictures, the slide comes as its largest picture. |
| Excel (.xlsx) | Parts of one sheet as a table, with a maximum of 200 rows in each part. |
| Word (.docx) | Sections of approximately 4,000 characters, with headings, lists, and tables. |
| Text and code | Sections (CSV, LaTeX, MATLAB, Python, and other text formats). |
| ZIP | The list of files in the ZIP file. |

- **Parameters:** `cmid`, `file` (the name as the list shows it), and `area`. To get more of the
  file, use `pages` (for example `"5"` or `"5-12"`), `offset`, and `max_chars`. `max_chars` is
  2,000 to 80,000, and the default is 40,000.
- **The first line of each result** tells the pages that came back. It also gives the correct calls
  for the remaining pages. The assistant can send all these calls together.
- **The result identifies all pages, also pages without text.** For a page without text, the
  result gives the cause: empty, only an image, the tool cannot read it, or damaged.
- **Images:** a maximum of three for each call. Each image is a JPEG of a maximum of 180 KB. If the
  tool cannot use an image, that image does not count as one of the three.
- **Limits:** files of a maximum of 64 MB, and approximately 2 million characters of text for each
  file. The tool reads files in an isolated worker with a time limit (30 seconds) and memory limits.
  Thus, a damaged or dangerous file cannot stop the server.
- **Files that the tool cannot read:** Office formats from before 2007 (.doc, .xls, .ppt), images,
  and files with a password. Use `download_file` and open these files on your computer.
- **Cache:** the tool keeps the text for 10 minutes. Thus, when the assistant reads more parts of a
  file, the tool downloads the file only one time.

### `download_file`

`download_file` saves files from Moodle to your computer. It saves a maximum of 10 files in each
call. Each file must have the name that Moodle shows for it. There is no mode that saves all files
of a course, and you cannot use wildcards.

- **Folder:** the default folder is `Downloads/Moodle Study/<course>/`. You can change the folder
  in [Configuration](configuration.md#optional-values).
- **Result:** the result has one line for each file and tells where the file is. If one file
  cannot be saved, the tool continues with the other files.
- **No replaced files:** the tool does not replace a file. If the same file is in the folder, the
  result shows that file. If a different file with the same name is in the folder, the tool saves
  the new file as `name (1).ext`.
- **File date:** each saved file has the date that Moodle shows for it, not the date of the
  download.
- **Download mark:** each saved file gets the usual mark for files from the internet (macOS
  quarantine, Windows Zone.Identifier). Thus, your computer operates on it as on other downloaded
  files.
- **Download limits:** the default limit is 100 MB for each file. You can set it from 1 MB to 500 MB.
  One call saves a maximum of 500 MB.

The file is only on your computer. The assistant cannot read a file in a format that `read_file`
does not read. To give that file to the assistant, drag the saved file into the chat.
