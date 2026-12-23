import type { ApiRequest } from '../../../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../../../lib/api';
import { getDb } from '../../../../../../lib/db';
import { requestRetry } from '../../../../../../lib/store';
import { startWorker } from '../../../../../../lib/worker';


export async function POST(request: ApiRequest, context: { params: Promise<{ id: string }> }) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    requestRetry(id);
    startWorker();
    return noStoreJson({ queued: true, id });
  } catch (error) {
    return routeError(error);
  }
}
