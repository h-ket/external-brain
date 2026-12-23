import type { ApiRequest } from '../../../../../../lib/api';
import { jsonError, noStoreJson, readJsonBody, requireSessionAuth, routeError } from '../../../../../../lib/api';
import { getDb } from '../../../../../../lib/db';
import { OrganizerError, testProviderConnection } from '../../../../../../lib/organizer';
import type { ProviderDraftInput } from '../../../../../../lib/model-settings';


export async function POST(request: ApiRequest) {
  const unauthorized = requireSessionAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const body = await readJsonBody(request);
    const result = await testProviderConnection(getDb(), body as Partial<ProviderDraftInput>);
    return noStoreJson(result);
  } catch (error) {
    if (error instanceof OrganizerError && error.kind === 'config') {
      return jsonError('config', error.message, 400);
    }
    return routeError(error);
  }
}
