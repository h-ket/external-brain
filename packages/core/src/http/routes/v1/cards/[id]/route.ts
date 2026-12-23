import type { ApiRequest } from '../../../../../lib/api';
import { noStoreJson, readJsonBody, requireApiAuth, routeError } from '../../../../../lib/api';
import { getDb } from '../../../../../lib/db';
import { DomainError, editCard, getCardDetail, getCardRow, softDeleteCard } from '../../../../../lib/store';
import type { CardEditInput } from '../../../../../lib/types';


type Context = { params: Promise<{ id: string }> };

export async function GET(request: ApiRequest, context: Context) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    getCardRow(getDb(), id);
    return noStoreJson({ card: getCardDetail(getDb(), id) });
  } catch (error) {
    return routeError(error);
  }
}

export async function PATCH(request: ApiRequest, context: Context) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    const body = (await readJsonBody(request)) as unknown as CardEditInput;
    if (!body || typeof body !== 'object') throw new DomainError('bad_json', '编辑内容格式无效', 400);
    const result = editCard(getDb(), id, body);
    return noStoreJson(result);
  } catch (error) {
    return routeError(error);
  }
}

export async function DELETE(request: ApiRequest, context: Context) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const { id } = await context.params;
    const result = softDeleteCard(getDb(), id);
    return noStoreJson({ ...result, cardId: id });
  } catch (error) {
    return routeError(error);
  }
}
