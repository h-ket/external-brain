import type { ApiRequest } from '../../../../lib/api';
import { requireApiAuth, routeError } from '../../../../lib/api';
import { getDb, plain } from '../../../../lib/db';
import { appTimezone } from '../../../../lib/store';
import { APP_VERSION } from '../../../../lib/version';


export async function GET(request: ApiRequest) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const db = getDb();
    const read = (table: string) => (db.prepare(`SELECT * FROM ${table}`).all() as Record<string, any>[]).map((row) => plain<Record<string, any>>(row));
    const payload = {
      app: 'external-brain',
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      timezone: appTimezone(),
      schemaVersion: 1,
      raw_items: read('raw_items'),
      cards: read('cards'),
      metadata_revisions: read('metadata_revisions'),
      overlays: read('overlays'),
      tasks: read('tasks'),
      events: read('events'),
      decisions: read('decisions'),
      ai_runs: read('ai_runs'),
      change_log: read('change_log'),
    };
    const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 13);
    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="external-brain-export-${stamp}.json"`,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error) {
    return routeError(error);
  }
}
