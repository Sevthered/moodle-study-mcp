# Sign in

moodle-study-mcp uses the same type of token as the Moodle app (the "Moodle mobile web service").
You get this token when you sign in. You do not give your password to the tool or to the
assistant.

## Add your site first

Add each Moodle site one time. Use the address that your browser shows when you open the site.
Use one of these methods:

- Tell your assistant: *"Add my Moodle site https://moodle.example.edu"*.
- Run `npx moodle-study-mcp add-site https://moodle.example.edu`.

The tool makes sure that the site has the mobile web service on. It also reads the configuration
of the site (without a sign-in) to find the sign-in methods that the site has. At this step, the tool
keeps no token or password.

The configuration of the site also gives the address of the site. This must be the address that you
gave, or an address below it. If it is not, the tool does not add the site. It shows you the two
addresses.

### Presets

Some universities and schools have a **preset**. A preset gives the address of the site for you.
A preset helps when a university or school has one Moodle site for each academic year.

- Run `npx moodle-study-mcp add-site --preset <id> --year 2026-27`.
- If you do not give `--year`, the tool uses the academic year that is in progress. A new academic year starts
  on 1 September.
- To see the list of presets, run `npx moodle-study-mcp help`.

## The three sign-in methods

| Method | Where | When to use it |
|---|---|---|
| **Browser** | The `login` tool, or `npx moodle-study-mcp login` | Use this method first. It operates with single sign-on and two-factor authentication. |
| **Manual** | `npx moodle-study-mcp login --manual` | Use it when the browser method cannot start Chrome or Edge, or when your computer stops it. |
| **Paste a token** | `npx moodle-study-mcp login --paste`, or the token field in Claude Desktop | Use it when your site shows a **Security keys** page and the other methods do not operate. |

The configuration of each site sets the methods that it has. The `list_sites` tool and the result
of the `add_site` tool show these methods.

The manual method and the paste method are not available as assistant tools. With these methods,
you copy a token or a link that contains a token. A token must not go through the chat.

### Browser

The `login` tool and `npx moodle-study-mcp login` do these steps:

1. The tool opens Google Chrome or Microsoft Edge on your screen, with a new temporary profile.
2. For the first sign-in to a site, the browser shows the [site check page](#the-site-check-page).
3. The browser shows the usual sign-in page of your university or school.
4. You sign in. You also do all the steps that the page shows, for example two-factor
   authentication.
5. Moodle gives the token to the tool. The tool keeps the token and closes the window.

The tool waits for a maximum of 5 minutes. This time includes the time on the site check page.

The temporary profile cannot see the cookies, passwords, or history of your usual browser. The tool
deletes the profile after the sign-in. On Windows, this can stop if a file in the profile is open.
In this condition, the next sign-in deletes the remaining profiles that the tool made more than 6
hours before.

### The site check page

For the first sign-in to a site, the browser shows a page from the tool. This page does not come
from the internet. The page shows:

- The title "Your AI assistant wants you to sign in to *host*". The *host* is the address of the
  site, for example `moodle.example.edu`.
- The text "Is this the address of your Moodle site?"
- Two buttons: **Yes, continue** and **No, close**.
- The text "If you did not ask to sign in, close this window."

Do these steps:

1. Compare the address on the page with the address of your Moodle site.
2. If the two addresses are the same, click **Yes, continue**.
3. If the addresses are not the same, click **No, close**.
4. If you did not tell your assistant to sign you in, close the window.

When you click **No, close** or close the window, the sign-in stops. The browser does not go to
the site.

**The function of this page:** Text in a course or in a file can tell the assistant to add an
incorrect site. That site can show a sign-in page that looks the same as the page of your
university or school. The assistant cannot click the buttons on the site check page through the
tools of moodle-study-mcp. You must click them.

The browser does not show the site check page in these conditions:

- The site comes from a preset, for example UAB.
- You signed in to the site before.

### Manual

Use this method only if your site lets you use it.

1. Run `npx moodle-study-mcp login --manual`. The tool shows a link.
2. Open the link in a browser.
3. Sign in.
4. Find the page that tells you that the app starts. Make sure that the address of this page is the
   address of the site in the link from step 1. If it is not the same, stop.
5. Right-click **Click here to launch the app**.
6. Copy the link address.
7. Paste the link into the terminal. The terminal does not show the text that you paste.

If your browser tells you that it will open an app, click the button that cancels it.

The tool makes sure that the link agrees with the request that it started, and with your site.
Then it keeps the token.

Some sites set their app sign-in to "via the app", which shows the sign-in page in the app. These
sites accept the link only immediately after a new sign-in. Only the browser method can do this.
Thus, the tool does not give the manual method for these sites.

### Paste a token

Your Moodle site can show a **Security keys** page in **Preferences**. If this page shows a row for
the **Moodle mobile web service**, copy the token in the **Key** column. Then use one of these
methods:

- Run `npx moodle-study-mcp login --paste` and paste the token. The terminal does not show the text
  that you paste.
- In Claude Desktop, put the site address and the token in **Settings** > **Extensions** >
  **Moodle Study (read-only)**. Then add the same site with the `add_site` tool, if you did not
  add it before.

Claude Desktop keeps the token in the credential store of your computer (macOS Keychain or Windows
Credential Manager).

Many universities and schools do not show the **Security keys** page to students. If you cannot
find it, use one of the other methods.

## Where the tool keeps the token

The tool keeps each token in the credential store of your computer:

- **macOS:** the login keychain (Keychain Access), service `moodle-study-mcp`, one item for each
  site.
- **Windows:** Windows Credential Manager, one item for each site. Windows does not let the tool
  set how the item stays on the computer. Thus, with a roaming profile, the item can go to other
  computers that you sign in to.
- **Environment variables:** you can also give a token in an environment variable, for example in
  the configuration of an MCP client. Most clients keep their configuration in a plain-text file.
  Thus, use the credential store if you can. Refer to
  [Configuration](configuration.md#environment-variables).

If the tool cannot use the credential store, it tells you. It does not write the token to a file.
The tool does not show the token to the assistant. It does not print the token or write it to a
log.

## Examine, sign out, and remove

- `auth_status` (or `npx moodle-study-mcp status`) sends the stored token to Moodle to make sure
  that it operates.
- `logout` (or `npx moodle-study-mcp logout`) deletes the token from the credential store.
- `remove_site` (or `npx moodle-study-mcp remove-site <alias>`) removes the site and deletes its
  token.

`logout` does not change a token in an environment variable. To remove that token, remove it from
the configuration of your client.

After `logout`, Moodle continues to accept the token until the token is expired. To stop it before then, go to
**Preferences** > **Security keys** in Moodle and click **Reset**. If your site does not show this
page, speak to the administrators of the site.

## When the token is expired

Your university or school sets the time that a token operates. After this time, the token is
expired. When Moodle does not accept a token, the tool does not use that site again until you sign
in again. The tool tells you to sign in again. It does not try again with the same token.
