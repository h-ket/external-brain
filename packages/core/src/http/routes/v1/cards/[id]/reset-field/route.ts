import type { ApiRequest } from '../../../../../../lib/api';
import { noStoreJson, readJsonBody, requireApiAuth, routeError } from '../../../../../../lib/api';
import { getDb } from '../../../../../../lib/db';
import { resetField } from '../../../../../../lib/store';
import type { MetadataField } from '../../../../../../lib/types';


export async function POST(request: ApiRequest, context: { params: Promise<{ id: string }> }) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    const body = await readJsonBody(request);
    const field = String(body.field || '') as MetadataField;
    const result = resetField(getDb(), id, field);
    return noStoreJson(result);
  } catch (error) {
    return routeError(error);
  }
}
