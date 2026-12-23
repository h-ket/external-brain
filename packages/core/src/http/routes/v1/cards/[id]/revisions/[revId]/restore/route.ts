import type { ApiRequest } from '../../../../../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../../../../../lib/api';
import { getDb } from '../../../../../../../../lib/db';
import { restoreRevision } from '../../../../../../../../lib/store';


export async function POST(request: ApiRequest, context: { params: Promise<{ id: string; revId: string }> }) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id, revId } = await context.params;
    const result = restoreRevision(getDb(), id, revId);
    return noStoreJson(result);
  } catch (error) {
    return routeError(error);
  }
}
