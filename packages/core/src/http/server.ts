import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { attachRequestContext, jsonError } from '../lib/api';
import { CORE_ROUTES } from './routes';
import { startWorker } from '../lib/worker';
import { validateProductionConfig } from '../lib/env';

const MAX_REQUEST_BYTES = 2 * 1024 * 1024;

function nodeHeadersToHeaders(incoming: IncomingMessage['headers']): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, item);
    } else {
      headers.set(name, value);
    }
  }
  return headers;
}

async function readBody(req: IncomingMessage): Promise<Buffer | undefined> {
  if (req.method === 'GET' || req.method === 'HEAD') return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_REQUEST_BYTES) throw Object.assign(new Error('payload too large'), { code: 'TOO_LARGE' });
    chunks.push(buffer);
  }
  return chunks.length ? Buffer.concat(chunks) : Buffer.alloc(0);
}

const API_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Permitted-Cross-Domain-Policies': 'none',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

function applySecurityHeaders(response: Response): Response {
  for (const [name, value] of Object.entries(API_SECURITY_HEADERS)) {
    if (!response.headers.has(name)) response.headers.set(name, value);
  }
  return response;
}

async function dispatchCoreRequest(request: Request): Promise<Response> {
  const url = new URL(request.url);
  for (const route of CORE_ROUTES) {
    const match = route.regex.exec(url.pathname);
    if (!match) continue;
    const handler = route.methods[request.method];
    if (!handler) {
      const response = jsonError('method_not_allowed', '不支持此请求方法', 405);
      response.headers.set('Allow', Object.keys(route.methods).join(', '));
      return response;
    }
    const params: Record<string, string> = {};
    route.paramNames.forEach((name, index) => {
      try {
        params[name] = decodeURIComponent(match[index + 1]);
      } catch {
        params[name] = match[index + 1];
      }
    });
    const apiRequest = attachRequestContext(request, url);
    return handler(apiRequest, { params: Promise.resolve(params) });
  }
  return jsonError('not_found', '接口不存在', 404);
}

/** Handle a standard Fetch Request using the Core route table. */
export async function handleCoreRequest(request: Request): Promise<Response> {
  return applySecurityHeaders(await dispatchCoreRequest(request));
}

function sendResponse(res: ServerResponse, response: Response): void {
  res.statusCode = response.status;
  if (response.statusText) res.statusMessage = response.statusText;
  response.headers.forEach((value, name) => {
    if (name.toLowerCase() !== 'set-cookie') res.setHeader(name, value);
  });
  const cookieHeaders = (response.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  if (cookieHeaders.length > 0) res.setHeader('Set-Cookie', cookieHeaders);
  void response.arrayBuffer().then((body) => {
    res.end(Buffer.from(body));
  });
}

export function createCoreHttpServer(): Server {
  return createServer(async (req, res) => {
    try {
      const host = req.headers['x-forwarded-host'] || req.headers.host || '127.0.0.1';
      const url = new URL(req.url || '/', `http://${host}`);
      let body: Buffer | undefined;
      try {
        body = await readBody(req);
      } catch (error) {
        if ((error as { code?: string }).code === 'TOO_LARGE') {
          sendResponse(res, jsonError('too_large', '请求内容过大', 413));
          return;
        }
        throw error;
      }
      const request = new Request(url, {
        method: req.method || 'GET',
        headers: nodeHeadersToHeaders(req.headers),
        body: body && body.length > 0 ? new Uint8Array(body) : undefined,
      });
      const response = await handleCoreRequest(request);
      sendResponse(res, response);
    } catch (error) {
      console.error('[external-brain core] request failed:', error instanceof Error ? `${error.name}: ${error.message}` : 'unknown');
      if (!res.headersSent) sendResponse(res, jsonError('internal', 'Core 服务暂时遇到问题，请稍后重试', 500));
      else res.end();
    }
  });
}

export function startCoreHttpServer(options: { host?: string; port?: number; startWorker?: boolean } = {}): Promise<Server> {
  validateProductionConfig();
  const host = options.host || process.env.CORE_HOST || '127.0.0.1';
  const port = options.port ?? Number(process.env.CORE_PORT || process.env.PORT || 4100);
  const server = createCoreHttpServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.off('error', reject);
      const address = server.address() as AddressInfo | null;
      console.log(`[external-brain core] listening on http://${host}:${address?.port ?? port}`);
      if (options.startWorker !== false) startWorker();
      resolve(server);
    });
  });
}
