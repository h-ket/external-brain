import { type ApiRequest, noStoreJson, sessionCookieHeader } from '../../../../../lib/api';
import {
  SESSION_MAX_AGE_SECONDS,
  verifyPasscode,
} from '../../../../../lib/auth';
import { jsonError, readJsonBody, routeError } from '../../../../../lib/api';
import { getDb } from '../../../../../lib/db';
import { checkRateLimit } from '../../../../../lib/rate-limit';


export async function POST(request: ApiRequest) {
  try {
    // Single-owner deployment: use a trusted global key instead of a
    // client-spoofable forwarded IP. The same limiter covers all endpoints.
    const limit = checkRateLimit(getDb(), 'login:owner', 10, 5 * 60_000);
    if (!limit.allowed) {
      const response = jsonError('rate_limited', '尝试次数过多，请稍后再试', 429);
      response.headers.set('Retry-After', String(limit.retryAfterSeconds));
      return response;
    }
    const body = await readJsonBody(request);
    const passcode = typeof body.passcode === 'string' ? body.passcode : '';
    if (!verifyPasscode(passcode)) {
      return jsonError('invalid_passcode', '口令不正确，请再试一次', 401);
    }
    const response = noStoreJson({ authenticated: true });
    response.headers.set('Set-Cookie', sessionCookieHeader(SESSION_MAX_AGE_SECONDS));
    return response;
  } catch (error) {
    return routeError(error);
  }
}
