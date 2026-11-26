/**
 * The ONLY Moodle web-service functions this server may call. The mobile-service token can
 * write (assignment submission, blog, comments, calendar…), so read-only is enforced here,
 * not by tool annotations. Add a function only when a tool needs it, and only if it reads.
 */
export const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set([
  'core_webservice_get_site_info',
  'core_course_get_enrolled_courses_by_timeline_classification',
]);

export function isAllowed(fn: string): boolean {
  return ALLOWED_FUNCTIONS.has(fn);
}
