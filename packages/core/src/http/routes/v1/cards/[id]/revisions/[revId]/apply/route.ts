import type { ApiRequest } from '../../../../../../../../lib/api';
import { noStoreJson, readJsonBody, requireApiAuth, routeError } from '../../../../../../../../lib/api';
import { getDb } from '../../../../../../../../lib/db';
import { applyRevision } from '../../../../../../../../lib/store';


type Context = { params: Promise<{ id: string; revId: string }> };

function indexList(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.map(Number).filter((item) => Number.isInteger(item) && item >= 0 && item < 20);
}

export async function POST(request: ApiRequest, context: Context) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id, revId } = await context.params;
    const body = await readJsonBody(request);
    const result = applyRevision(getDb(), id, revId, {
      addTaskIndexes: indexList(body.addTaskIndexes),
      addEventIndexes: indexList(body.addEventIndexes),
    });
    return noStoreJson(result);
  } catch (error) {
    return routeError(error);
  }
}
