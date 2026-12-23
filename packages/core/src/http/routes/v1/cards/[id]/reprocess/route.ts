import type { ApiRequest } from '../../../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../../../lib/api';
import { getDb } from '../../../../../../lib/db';
import { createReprocessCandidate } from '../../../../../../lib/store';


export async function POST(request: ApiRequest, context: { params: Promise<{ id: string }> }) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    const preview = await createReprocessCandidate(getDb(), id);
    return noStoreJson({ preview });
  } catch (error) {
    return routeError(error);
  }
}
