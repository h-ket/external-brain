import type { ApiRequest } from '../../../../lib/api';
import { noStoreJson, requireApiAuth, routeError } from '../../../../lib/api';
import { getDb } from '../../../../lib/db';
import { searchCards } from '../../../../lib/queries';


export async function GET(request: ApiRequest) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const params = request.nextUrl.searchParams;
    const q = (params.get('q') || '').slice(0, 200);
    const tag = (params.get('tag') || '').slice(0, 40) || null;
    return noStoreJson(searchCards(getDb(), { q, tag }));
  } catch (error) {
    return routeError(error);
  }
}
