# Security policy

moodle-study-mcp keeps a Moodle token for each site and reads course data for an assistant. A
security problem in this tool can give other persons access to the Moodle account of a student.
Thank you for reporting problems in private.

## Versions with security corrections

Only the latest release gets security corrections. Before you report a problem, make sure that it
also occurs in the latest release.

## Report a vulnerability

1. Open the [Security tab](https://github.com/Sevthered/moodle-study-mcp/security) of this repository.
2. Click **Report a vulnerability**.
3. Write the steps that cause the problem, the result, and the version.

CAUTION: Do not open a public issue for a security problem. Other persons can read public issues
before there is a correction.

CAUTION: Do not put your token, your password or course content from your Moodle in the report.
Use a fake value and a test site.

The maintainer tries to reply in 7 days. When the correction is complete, the maintainer publishes a
release and a security advisory. The advisory gives your name if you agree.

## Scope

These problems are in scope:

- A token, a private token or a password goes to a log, a tool result, a file or a different site.
- The tool sends a Moodle function that is not in its list of read-only functions.
- The tool saves a file in a folder that is not the download folder.
- The tool replaces a file in the download folder.
- Text from a course or a file makes the tool open a sign-in page for a different site. The browser
  does not show the site check page first.
- A release file is different from the file that the release workflow built.

These problems are out of scope:

- Problems in Moodle. Report them to [Moodle](https://moodle.org/security/) or to your institution.
- How an assistant or an AI provider uses the data that the student gives it.
- A computer that a different person controls.
