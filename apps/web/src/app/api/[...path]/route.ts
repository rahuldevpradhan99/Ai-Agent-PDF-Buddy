import { NextRequest } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const API_INTERNAL_URL = (process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000').replace(/\/+$/, '');

async function proxyRequest(
  request: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  const targetUrl = new URL(`${API_INTERNAL_URL}/api/${path.join('/')}`);
  targetUrl.search = request.nextUrl.search;

  const forwardHeaders = new Headers();
  const allowedHeaderNames = ['accept', 'content-type', 'cookie', 'authorization', 'x-forwarded-proto'];
  for (const name of allowedHeaderNames) {
    const val = request.headers.get(name);
    if (val) forwardHeaders.set(name, val);
  }
  if (!forwardHeaders.has('x-forwarded-proto')) {
    forwardHeaders.set('x-forwarded-proto', request.nextUrl.protocol.replace(/:$/, ''));
  }

  const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
  const bodyBuffer = hasBody ? await request.arrayBuffer() : undefined;

  try {
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers: forwardHeaders,
      body: bodyBuffer && bodyBuffer.byteLength > 0 ? bodyBuffer : undefined,
      redirect: 'manual',
    });

    const responseHeaders = new Headers();
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === 'set-cookie' || lower === 'content-encoding' || lower === 'transfer-encoding' || lower === 'connection') {
        return;
      }
      responseHeaders.set(key, value);
    });

    const getSetCookie = (upstream.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
    if (typeof getSetCookie === 'function') {
      for (const cookie of getSetCookie.call(upstream.headers)) {
        responseHeaders.append('set-cookie', cookie);
      }
    } else {
      const singleCookie = upstream.headers.get('set-cookie');
      if (singleCookie) responseHeaders.append('set-cookie', singleCookie);
    }

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: responseHeaders,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Backend unavailable';
    return new Response(JSON.stringify({ error: `API proxy error: ${msg}` }), {
      status: 502,
      headers: { 'content-type': 'application/json' },
    });
  }
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, ctx);
}
export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, ctx);
}
export async function PUT(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, ctx);
}
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, ctx);
}
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return proxyRequest(req, ctx);
}
