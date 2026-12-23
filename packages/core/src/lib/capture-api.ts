import { type ApiRequest, jsonError, noStoreJson, readJsonBody, requireApiAuth, routeError } from './api';
import { getDb } from './db';
import { checkRateLimit } from './rate-limit';
import { captureRawItem, projectCard, utcNow } from './store';
import { startWorker } from './worker';

/** Shared implementation for POST /raw-items and the shorter POST /capture alias. */
export async function handleCaptureRequest(request: ApiRequest) {
  const unauthorized = requireApiAuth(request);
  if (unauthorized) return unauthorized;
  try {
    const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'local';
    const limit = checkRateLimit(`capture:${ip}`, 180, 60_000);
    if (!limit.allowed) {
      const limited = jsonError('rate_limited', '丢得太快了，先歇一分钟再继续。输入内容没有被清空。', 429);
      limited.headers.set('Retry-After', String(limit.retryAfterSeconds));
      return limited;
    }
    const body = await readJsonBody(request);
    const text = typeof body.text === 'string' ? body.text : body.content;
    const result = captureRawItem({
      text,
      sourceChannel: body.sourceChannel ?? body.source_channel,
    });
    startWorker();
    const card = projectCard(getDb(), result.cardId);
    return noStoreJson(
      { ok: true, cardId: result.cardId, rawId: result.rawId, state: result.state, savedAt: utcNow(), card },
      { status: 201 },
    );
  } catch (error) {
    return routeError(error);
  }
}
