import type { ApiRequest } from '../../../../../lib/api';
import { noStoreJson, readJsonBody, requireApiAuth, routeError } from '../../../../../lib/api';
import { getDb } from '../../../../../lib/db';
import { resolveDecision } from '../../../../../lib/store';


export async function PATCH(request: ApiRequest, context: { params: Promise<{ id: string }> }) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    const body = await readJsonBody(request);
    const action = body.action === 'dismiss' ? 'dismiss' : 'resolve';
    const optionIndex = typeof body.optionIndex === 'number' ? body.optionIndex : Number(body.optionIndex);
    const result = resolveDecision(getDb(), id, { action, optionIndex });
    return noStoreJson(result);
  } catch (error) {
    return routeError(error);
  }
}
