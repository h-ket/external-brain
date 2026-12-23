import type { ApiRequest } from '../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../lib/api';
import { getDb } from '../../../../lib/db';
import { listTrash } from '../../../../lib/store';


export async function GET(request: ApiRequest) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    return noStoreJson({ cards: listTrash(getDb()) });
  } catch (error) {
    return routeError(error);
  }
}
