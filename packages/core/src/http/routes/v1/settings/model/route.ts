import type { ApiRequest } from '../../../../../lib/api';
import { noStoreJson, readJsonBody, requireSessionAuth, routeError } from '../../../../../lib/api';
import { getDb } from '../../../../../lib/db';
import { getModelSettingsView, saveModelSettings, type ProviderDraftInput } from '../../../../../lib/model-settings';


export async function GET(request: ApiRequest) {
  const unauthorized = requireSessionAuth(request);
  if (unauthorized) return unauthorized;
  try {
    return noStoreJson(getModelSettingsView(getDb()));
  } catch (error) {
    return routeError(error);
  }
}

export async function PUT(request: ApiRequest) {
  const unauthorized = requireSessionAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const body = await readJsonBody(request);
    const view = saveModelSettings(getDb(), body as Partial<ProviderDraftInput>);
    return noStoreJson(view);
  } catch (error) {
    return routeError(error);
  }
}
