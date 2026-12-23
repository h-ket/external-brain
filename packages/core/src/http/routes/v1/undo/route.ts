import type { ApiRequest } from '../../../../lib/api';
import { noStoreJson, readJsonBody, requireApiAuth, routeError } from '../../../../lib/api';
import { getDb } from '../../../../lib/db';
import { DomainError, undoChange } from '../../../../lib/store';


export async function POST(request: ApiRequest) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const body = await readJsonBody(request);
    const changeId = typeof body.changeId === 'string' ? body.changeId : '';
    if (!changeId) throw new DomainError('bad_request', '缺少要撤销的操作', 400);
    return noStoreJson(undoChange(getDb(), changeId));
  } catch (error) {
    return routeError(error);
  }
}
