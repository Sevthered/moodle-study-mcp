/**
 * The ONLY Moodle web-service functions this server may call. The mobile-service token can
 * write (assignment submission, blog, comments, calendar…), so read-only is enforced here,
 * not by tool annotations. Add a function only when a tool needs it, and only if it reads.
 */
export const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set([
  'core_webservice_get_site_info',
  'core_course_get_enrolled_courses_by_timeline_classification',
  'core_course_get_contents',
  'core_course_get_course_module',
  'core_calendar_get_action_events_by_timesort',
  'core_calendar_get_action_events_by_courses',
  'mod_assign_get_assignments',
  'mod_assign_get_submission_status',
  'gradereport_overview_get_course_grades',
  'gradereport_user_get_grade_items',
  // get_course_item: intro/detail of one activity (all `type => 'read'` in Moodle 4.5 services.php).
  'mod_quiz_get_quizzes_by_courses',
  'mod_page_get_pages_by_courses',
  'mod_resource_get_resources_by_courses',
  'mod_folder_get_folders_by_courses',
  'mod_url_get_urls_by_courses',
  'mod_label_get_labels_by_courses',
  'mod_book_get_books_by_courses',
  'mod_forum_get_forums_by_courses',
]);

export function isAllowed(fn: string): boolean {
  return ALLOWED_FUNCTIONS.has(fn);
}
