import type { ApiRequest } from '../../../../../lib/api';
import { isAuthenticated, noStoreJson } from '../../../../../lib/api';
import { usesDevelopmentDefaultPasscode } from '../../../../../lib/auth';
import { activeProviderModel, activeProviderName } from '../../../../../lib/organizer';
import { APP_VERSION } from '../../../../../lib/version';


export async function GET(request: ApiRequest) {
  return noStoreJson({
    authenticated: isAuthenticated(request),
    timezone: process.env.APP_TIMEZONE || 'Asia/Shanghai',
    provider: activeProviderName(),
    model: activeProviderName() === 'local' ? '本地整理器' : activeProviderModel(),
    showsDefaultPasscodeHint: usesDevelopmentDefaultPasscode(),
    version: APP_VERSION,
  });
}
