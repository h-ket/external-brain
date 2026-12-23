import type { ApiRequest } from '../../../../lib/api';
import { noStoreJson, readJsonBody, requireSessionAuth, routeError } from '../../../../lib/api';
import { getDb } from '../../../../lib/db';
import { createApiToken, listApiTokens } from '../../../../lib/tokens';


export async function GET(request: ApiRequest) {
  const unauthorized = requireSessionAuth(request);
  if (unauthorized) return unauthorized;
  try {
    return noStoreJson({ tokens: listApiTokens(getDb()) });
  } catch (error) {
    return routeError(error);
  }
}

export async function POST(request: ApiRequest) {
  const unauthorized = requireSessionAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const body = await readJsonBody(request);
    const name = typeof body.name === 'string' ? body.name : '';
    return noStoreJson(createApiToken(getDb(), name), { status: 201 });
  } catch (error) {
    return routeError(error);
  }
}
