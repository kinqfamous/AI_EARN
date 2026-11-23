import { createHmac, timingSafeEqual } from 'node:crypto';
import { adminDbConfig, adminRpc, noStoreHeaders } from '@/lib/admin/auth';
import { gameUser, uuidPattern } from '@/lib/earn-more/server';

export const dynamic = 'force-dynamic';

function sign(value: string) {
  const secret = adminDbConfig().key;
  if (!secret) throw new Error('DIAMOND_FLIP_HISTORY_CURSOR_SECRET_MISSING');
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export async function GET(request: Request) {
  if (!await gameUser(request)) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  const rawCursor = new URL(request.url).searchParams.get('cursor');
  let cursor: { createdAt: string; id: string } | null = null;
  if (rawCursor !== null) {
    try {
      const [encoded, suppliedSignature, extra] = rawCursor.split('.');
      if (!encoded || !suppliedSignature || extra) throw new Error();
      const expected = Buffer.from(sign(encoded));
      const supplied = Buffer.from(suppliedSignature);
      if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) throw new Error();
      const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)) ||
          typeof value.id !== 'string' || !uuidPattern.test(value.id) ||
          Object.keys(value).sort().join(',') !== 'createdAt,id') throw new Error();
      cursor = { createdAt: value.createdAt, id: value.id };
    } catch {
      return Response.json({ code: 'INVALID_CURSOR' }, { status: 400, headers: noStoreHeaders() });
    }
  }

  try {
    const result = await adminRpc<Record<string, unknown>>('diamond_flip_recent_history_page', {
      p_cursor_at: cursor?.createdAt ?? null,
      p_cursor_id: cursor?.id ?? null,
    });
    const next = result.nextCursor && typeof result.nextCursor === 'object'
      ? result.nextCursor as { createdAt?: unknown; id?: unknown }
      : null;
    const nextCursor = next && typeof next.createdAt === 'string' && typeof next.id === 'string' && uuidPattern.test(next.id)
      ? (() => { const encoded = Buffer.from(JSON.stringify(next)).toString('base64url'); return `${encoded}.${sign(encoded)}`; })()
      : null;
    return Response.json({
      results: Array.isArray(result.results) ? result.results : [],
      hasMore: result.hasMore === true,
      nextCursor,
    }, { headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'DIAMOND_FLIP_HISTORY_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() });
  }
}
