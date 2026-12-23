import type { ApiRequest } from '../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../lib/api';
import { getDb } from '../../../../lib/db';
import { listFeed } from '../../../../lib/store';
import { getOverview } from '../../../../lib/queries';
import { startWorker } from '../../../../lib/worker';


export async function GET(request: ApiRequest) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    startWorker();
    const db = getDb();
    const params = request.nextUrl.searchParams;
    const limitRaw = Number(params.get('limit') || 30);
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 30;
    const feed = listFeed(db, { limit, cursor: params.get('cursor') });
    return noStoreJson({ ...feed, overview: getOverview(db) });
  } catch (error) {
    return routeError(error);
  }
}
