import type { ApiRequest } from '../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../lib/api';
import { getDb } from '../../../../lib/db';
import { getPendingCards } from '../../../../lib/queries';


export async function GET(request: ApiRequest) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    return noStoreJson({ cards: getPendingCards(getDb()) });
  } catch (error) {
    return routeError(error);
  }
}
