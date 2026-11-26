import { HttpError, MoodleError } from './errors.js';
import type { FetchLike } from './client.js';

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

/** Unauthenticated call; tells us whether the mobile service is on and how to log in. */
export async function getPublicConfig(wwwroot: string, fetchImpl: FetchLike = (u, i) => fetch(u, i)): Promise<PublicConfig> {
  const url = `${wwwroot}/lib/ajax/service-nologin.php?info=tool_mobile_get_public_config`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify([{ index: 0, methodname: 'tool_mobile_get_public_config', args: {} }]),
  });
  if (!response.ok) throw new HttpError(response.status, `HTTP ${response.status} reading the public config of ${wwwroot}`);
  const body = (await response.json()) as Array<{ error?: boolean; exception?: { message?: string; errorcode?: string }; data?: PublicConfig }>;
  const first = body[0];
  if (!first || first.error || !first.data) {
    throw new MoodleError(first?.exception?.errorcode ?? 'publicconfig', `${wwwroot} did not return a Moodle mobile public config`);
  }
  return first.data;
}
