import type { ApiRequest } from '../../../../../lib/api';
import { noStoreJson, requireSessionAuth, routeError } from '../../../../../lib/api';
import { getDb } from '../../../../../lib/db';
import { DomainError } from '../../../../../lib/store';
import { revokeApiToken } from '../../../../../lib/tokens';


export async function DELETE(request: ApiRequest, context: { params: Promise<{ id: string }> }) {
  const unauthorized = requireSessionAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    const apiToken = revokeApiToken(getDb(), id);
    if (!apiToken) throw new DomainError('not_found', 'Token 不存在', 404);
    return noStoreJson({ apiToken });
  } catch (error) {
    return routeError(error);
  }
}
