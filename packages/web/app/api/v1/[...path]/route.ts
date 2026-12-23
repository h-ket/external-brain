import type { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

async function proxyToCore(request: NextRequest, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const coreBase = (process.env.CORE_URL || 'http://127.0.0.1:4100').replace(/\/+$/, '');
  const { path } = await context.params;
  const incoming = new URL(request.url);
  const target = `${coreBase}/api/v1/${path.map((segment) => encodeURIComponent(segment)).join('/')}${incoming.search}`;

  const headers = new Headers(request.headers);
  for (const name of [...headers.keys()]) {
    if (HOP_BY_HOP.has(name) || ['host', 'content-length', 'accept-encoding'].includes(name)) headers.delete(name);
  }
  headers.set('x-forwarded-host', request.headers.get('host') || incoming.host);
  headers.set('x-forwarded-proto', incoming.protocol.replace(':', ''));

  let body: ArrayBuffer | undefined;
  if (!['GET', 'HEAD'].includes(request.method)) {
    const buffer = await request.arrayBuffer();
    if (buffer.byteLength > 0) body = buffer;
  }
  let upstream: Response;
  try {
    upstream = await fetch(target, {
      method: request.method,
      headers,
      body,
      redirect: 'manual',
      cache: 'no-store',
      signal: request.signal,
    });
  } catch {
    return new Response(JSON.stringify({
      error: { code: 'core_unavailable', message: '核心服务未运行，请用 npm run open 启动。' },
    }), {
      status: 502,
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    });
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower) || ['content-encoding', 'content-length'].includes(lower) || lower === 'set-cookie') return;
    responseHeaders.set(name, value);
  });
  const cookies = (upstream.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
  for (const cookie of cookies) responseHeaders.append('set-cookie', cookie);
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export {
  proxyToCore as DELETE,
  proxyToCore as GET,
  proxyToCore as HEAD,
  proxyToCore as PATCH,
  proxyToCore as POST,
  proxyToCore as PUT,
};
