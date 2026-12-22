import readline from 'node:readline';
import { Service, otherLogins } from './service.js';
import { decodeAppToken, isMoodleToken, launchUrl, newPassport, signatureBases } from './auth/apptoken.js';
import { redact } from './redact.js';
import { VERSION } from './server.js';
import { PRESETS } from './presets.js';

const HELP = `moodle-study-mcp ${VERSION} — read-only MCP server for the Moodle™ LMS

Usage:
  moodle-study-mcp                      start the MCP server on stdio (what MCP clients run)
  moodle-study-mcp add-site <url> [--alias A] [--default]
                                        your Moodle's address, e.g. https://moodle.example.edu
  moodle-study-mcp add-site --preset <id> [--year 2026-27] [--default]
                                        shortcut for an institution with one site per year (presets: ${Object.keys(PRESETS).join(', ')})
  moodle-study-mcp sites                list configured sites
  moodle-study-mcp login [--site A]     sign in through your browser (Chrome or Edge)
  moodle-study-mcp login --manual [--site A]
                                        sign in in any browser and paste the app link here
  moodle-study-mcp login --paste [--site A]
                                        paste a token from Moodle's Security keys page
  moodle-study-mcp status [--site A]    check the stored sign-in
  moodle-study-mcp logout [--site A]    delete the stored token from this computer
  moodle-study-mcp remove-site <A>
  moodle-study-mcp smoke [--site A] [--shape]  read-only end-to-end check (prints counts only);
                                       --shape prints the site's shape as JSON (counts, no names)

Tokens can also come from the environment (e.g. the MCP client config): MOODLE_TOKEN with
MOODLE_URL set to the site URL, or MOODLE_TOKEN_<ALIAS> with MOODLE_URL_<ALIAS>.
`;

export const COMMANDS = new Set(['add-site', 'sites', 'login', 'status', 'logout', 'remove-site', 'smoke', 'help', '--help', '-h', '--version', '-v']);

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

/** Reads a line without echoing it, so a pasted link does not stay in the terminal scrollback. */
function readHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const out = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WriteStream };
    process.stdout.write(prompt);
    out._writeToOutput = () => {};
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

export interface CliIo {
  out(line: string): void;
  err(line: string): void;
  /** Reads one line without echo. */
  readHidden(prompt: string): Promise<string>;
}

const STDIO: CliIo = {
  out: (line) => process.stdout.write(line + '\n'),
  err: (line) => process.stderr.write(line + '\n'),
  readHidden,
};

export async function runCli(argv: string[], service = new Service(), io: CliIo = STDIO): Promise<number> {
  const [cmd, ...args] = argv;
  const site = flag(args, '--site');
  const say = io.out;
  try {
    switch (cmd) {
      case 'help':
      case '--help':
      case '-h':
        say(HELP);
        return 0;
      case '--version':
      case '-v':
        say(VERSION);
        return 0;
      case 'add-site': {
        const url = args[0] && !args[0].startsWith('--') ? args[0] : undefined;
        const r = await service.addSite({ url, preset: flag(args, '--preset'), year: flag(args, '--year'), alias: flag(args, '--alias'), makeDefault: args.includes('--default'), allowHttp: true });
        say(`Added ${r.site.alias} — ${r.site.sitename} <${r.site.wwwroot}>${r.isDefault ? ' (default)' : ''}. Login methods: ${r.site.loginMethods.join(', ')}.`);
        return 0;
      }
      case 'sites': {
        const rows = await service.listSites();
        if (!rows.length) say('No sites. Add one: moodle-study-mcp add-site https://moodle.example.edu (your Moodle\'s address)');
        for (const r of rows) {
          say(`${r.isDefault ? '*' : ' '} ${r.site.alias.padEnd(12)} ${r.site.wwwroot}  ${r.info ? `signed in (${r.source}), Moodle ${r.info.release}` : r.error ? `error: ${redact(r.error)}` : 'not signed in'}`);
        }
        return 0;
      }
      case 'login': {
        if (args.includes('--paste')) {
          const { site: s } = await service.loginOptions(await service.sites.resolve(site));
          if (!s.loginMethods.includes('paste')) throw new Error(`${s.alias} does not support pasting a token. ${otherLogins(s)}`);
          say(`In Moodle, open Preferences → Security keys and copy the "Moodle mobile web service" key for ${s.wwwroot}.`);
          const token = await io.readHidden('Paste the key here (input is hidden) and press Enter: ');
          if (!isMoodleToken(token)) throw new Error('That is not a Moodle key (expected 32 letters and digits).');
          const r = await service.storeVerified(s, token);
          say(`Signed in to ${r.site.alias} as ${r.info.fullname}. Token stored in the OS keychain.`);
          return 0;
        }
        if (args.includes('--manual')) {
          const { site: s, pc } = await service.loginOptions(await service.sites.resolve(site));
          if (!s.loginMethods.includes('manual')) throw new Error(`${s.alias} does not support manual login. ${otherLogins(s)}`);
          const passport = newPassport();
          say(`1. Open this address in your browser and sign in:\n\n   ${launchUrl(s.wwwroot, passport, true)}\n`);
          say('2. On the page that says the app is launching, right-click the link "Click here to launch the app" and copy the link address.');
          say(`   The address of that page must start with ${s.wwwroot}/admin/tool/mobile/launch.php. If it does not, stop: the page is from a different site.`);
          say('   (Your browser may also ask to open an app — cancel that.)');
          const pasted = await io.readHidden('3. Paste the link here (input is hidden) and press Enter: ');
          const token = decodeAppToken(pasted, signatureBases(s.wwwroot, [pc.wwwroot, pc.httpswwwroot]), passport);
          const r = await service.storeVerified(s, token);
          say(`Signed in to ${r.site.alias} as ${r.info.fullname}. Token stored in the OS keychain.`);
          return 0;
        }
        say('Opening your browser — sign in there (up to 5 minutes)…');
        const r = await service.login(site);
        say(`Signed in to ${r.site.alias} as ${r.info.fullname}. Token stored in the OS keychain.`);
        return 0;
      }
      case 'status': {
        const r = await service.authStatus(site);
        say(r.signedIn ? `${r.site.alias}: signed in as ${r.info?.fullname} (token from ${r.source}).` : `${r.site.alias}: not signed in${r.error ? ` — ${redact(r.error)}` : ''}.`);
        return r.signedIn ? 0 : 1;
      }
      case 'logout': {
        const r = await service.logout(site);
        say(`${r.site.alias}: ${r.deleted ? 'stored token deleted' : 'no stored token'}.${r.envStillSet ? ' A token is still set via environment variable.' : ''} It stays valid on Moodle until it expires.`);
        return 0;
      }
      case 'remove-site': {
        if (!args[0]) throw new Error('Usage: moodle-study-mcp remove-site <alias>');
        const r = await service.removeSite(args[0]);
        say(`Removed ${r.site.alias}${r.tokenDeleted ? ' and its stored token' : ''}.`);
        return 0;
      }
      case 'smoke': {
        if (args.includes('--shape')) {
          // Counts, lengths and sizes only (src/shape.ts): safe to save for a benchmark site.
          io.out(JSON.stringify(await service.shape(site), null, 1));
          return 0;
        }
        const s = await service.sites.resolve(site);
        const info = await service.siteInfo(s, true);
        const courses = await service.listCourses(s.alias, 'current', undefined, true);
        const all = await service.listCourses(s.alias, 'all', undefined, true);
        say(`smoke ${s.alias}: Moodle ${info.release}; current courses ${courses.courses.length}; all courses ${all.courses.length}. OK`);
        return 0;
      }
      default:
        say(HELP);
        return 2;
    }
  } catch (err) {
    io.err(`Error: ${redact((err as Error).message)}`);
    return 1;
  }
}
