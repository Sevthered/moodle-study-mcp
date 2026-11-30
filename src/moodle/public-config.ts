import { HttpError, MoodleError } from './errors.js';
import { readCapped, type FetchLike } from './client.js';

export interface PublicConfig {
  wwwroot: string;
  httpswwwroot?: string;
  sitename: string;
  typeoflogin: number;
  launchurl?: string;
  enablewebservices: number;
  enablemobilewebservice: number;
  maintenanceenabled?: number;
}

/** Login types from tool_mobile: 1 = in the app, 2 = browser, 3 = embedded browser. */
export const LOGIN_VIA_APP = 1;

/** The public config is a few KB; a site that answers slowly or with more is not a Moodle site we can use. */
const PUBLIC_CONFIG_TIMEOUT_MS = 30_000;
const PUBLIC_CONFIG_MAX_BYTES = 1024 * 1024;

/** Unauthenticated call; tells us whether the mobile service is on and how to log in. */
export async function getPublicConfig(
  wwwroot: string,
  fetchImpl: FetchLike = (u, i) => fetch(u, i),
  timeoutMs = PUBLIC_CONFIG_TIMEOUT_MS,
): Promise<PublicConfig> {
  const url = `${wwwroot}/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config`;
  const signal = AbortSignal.timeout(timeoutMs);
  let body: Array<{ error?: boolean; exception?: { message?: string; errorcode?: string }; data?: PublicConfig }>;
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify([{ index: 0, methodname: 'tool_mobile_get_public_config', args: {} }]),
      signal,
    });
    if (!response.ok) throw new HttpError(response.status, `HTTP ${response.status} reading the public config of ${wwwroot}`);
    body = JSON.parse(await readCapped(response, PUBLIC_CONFIG_MAX_BYTES));
  } catch (err) {
    if (err instanceof HttpError) throw err;
    if (signal.aborted) throw new MoodleError('publicconfig', `${wwwroot} did not answer within ${Math.round(timeoutMs / 1000)} s`);
    // Not JSON, or cut at the size cap.
    if (err instanceof SyntaxError) {
      throw new MoodleError('publicconfig', `${wwwroot} did not return a Moodle mobile public config`);
    }
    throw err;
  }
  const first = body[0];
  if (!first || first.error || !first.data) {
    throw new MoodleError(first?.exception?.errorcode ?? 'publicconfig', `${wwwroot} did not return a Moodle mobile public config`);
  }
  return first.data;
}
