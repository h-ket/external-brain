import type { ApiRequest } from '../../../../../lib/api';
import { noStoreJson, readJsonBody, requireApiAuth, routeError } from '../../../../../lib/api';
import { getDb } from '../../../../../lib/db';
import { toggleTask } from '../../../../../lib/store';


export async function PATCH(request: ApiRequest, context: { params: Promise<{ id: string }> }) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    const body = await readJsonBody(request);
    const done = typeof body.done === 'boolean' ? body.done : undefined;
    return noStoreJson(toggleTask(getDb(), id, done));
  } catch (error) {
    return routeError(error);
  }
}
