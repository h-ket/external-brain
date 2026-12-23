import { type ApiRequest, noStoreJson, sessionCookieHeader } from '../../../../../lib/api';
import {
  SESSION_MAX_AGE_SECONDS,
  checkLoginRateLimit,
  clearLoginFailures,
  recordLoginFailure,
  verifyPasscode,
} from '../../../../../lib/auth';
import { jsonError, readJsonBody, routeError } from '../../../../../lib/api';


export async function POST(request: ApiRequest) {
  try {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
    const limit = checkLoginRateLimit(ip);
    if (!limit.allowed) {
      const response = jsonError('rate_limited', '尝试次数过多，请稍后再试', 429);
      response.headers.set('Retry-After', String(limit.retryAfterSeconds ?? 60));
      return response;
    }
    const body = await readJsonBody(request);
    const passcode = typeof body.passcode === 'string' ? body.passcode : '';
    if (!verifyPasscode(passcode)) {
      recordLoginFailure(ip);
      return jsonError('invalid_passcode', '口令不正确，请再试一次', 401);
    }
    clearLoginFailures(ip);
    const response = noStoreJson({ authenticated: true });
    response.headers.set('Set-Cookie', sessionCookieHeader(SESSION_MAX_AGE_SECONDS));
    return response;
  } catch (error) {
    return routeError(error);
  }
}
