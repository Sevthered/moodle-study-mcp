import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import type { Service } from '../service.js';
import { guarded, siteArg } from './common.js';

export const fileArgs = {
  site: siteArg,
  cmid: z.number().int().positive().describe('Course module id (cmid) of the activity that lists the file.'),
  file: z.string().min(1).max(500).describe('File name exactly as get_course_item or get_submission_status listed it, folder sub-path included.'),
  area: z
    .enum(['content', 'intro', 'submission', 'feedback'])
    .default('content')
    .describe('Where the file is listed: content (the resource or folder itself), intro (attached to the description), submission (handed in), feedback (from the teacher).'),
};

const mb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function registerFileTools(server: McpServer, service: Service): void {
  server.registerTool(
    'download_file',
    {
      title: 'Download a course file',
      description:
        'Saves one course file to the student\'s computer (Downloads/Moodle Study/<course>/, or the folder chosen in the extension ' +
        'settings) and returns where it was saved. Give the cmid and the file name exactly as get_course_item or ' +
        'get_submission_status listed it, and its area. Never overwrites a file; a second call for the same file reports the ' +
        'existing copy. One file per call; there is no bulk mode.',
      inputSchema: z.object(fileArgs),
      // Writes to the student's disk (never to Moodle), never overwrites, and repeats are no-ops.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    async (args, ctx) =>
      guarded('download_file', args, async () => {
        const r = await service.downloadFile(args.site, { cmid: args.cmid, file: args.file, area: args.area }, ctx.mcpReq.signal);
        const text = r.already
          ? `Already downloaded: "${r.name}" (${mb(r.bytes)}) is at ${r.path}`
          : `Saved "${r.name}" (${mb(r.bytes)}) to ${r.path}`;
        return {
          content: [
            {
              type: 'text',
              text: `${text}\nThe file is on the student's computer. Claude cannot open it from here: to have Claude read it, drag it into the chat.`,
            },
          ],
        };
      }),
  );
}
