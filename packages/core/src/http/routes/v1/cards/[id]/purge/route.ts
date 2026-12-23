import type { ApiRequest } from '../../../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../../../lib/api';
import { getDb } from '../../../../../../lib/db';
import { purgeCard } from '../../../../../../lib/store';


export async function DELETE(request: ApiRequest, context: { params: Promise<{ id: string }> }) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    purgeCard(getDb(), id);
    return noStoreJson({ purged: true, id });
  } catch (error) {
    return routeError(error);
  }
}
