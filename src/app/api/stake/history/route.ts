import { createHmac, timingSafeEqual } from 'node:crypto';
import { adminDbConfig, adminRpc } from '@/lib/admin/auth';
import { gameUser, headers, uuidPattern } from '@/lib/earn-more/server';

export const dynamic = 'force-dynamic';
function signature(value: string) {
  const secret = adminDbConfig().key;
  if (!secret) throw new Error('STAKE_CURSOR_SECRET_MISSING');
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export async function GET(request: Request) {
  const user = await gameUser(request);
  if (!user) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  let cursor: { createdAt: string; source: string; id: string } | null = null;
  const raw = new URL(request.url).searchParams.get('cursor');
  if (raw) {
    try {
      const [payload, suppliedSignature, extra] = raw.split('.');
      if (!payload || !suppliedSignature || extra) throw new Error();
      const expected = Buffer.from(signature(payload));
      const supplied = Buffer.from(suppliedSignature);
      if (expected.length !== supplied.length || !timingSafeEqual(expected, supplied)) throw new Error();
      const value = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (value.userId !== user || typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)) ||
          !['stake', 'flip'].includes(String(value.source)) || typeof value.id !== 'string' || !/^(?:[1-9]\d{0,18}|[0-9a-f-]{36})$/i.test(value.id)) throw new Error();
      cursor = { createdAt: value.createdAt, source: String(value.source), id: value.id };
    } catch { return Response.json({ code: 'INVALID_CURSOR' }, { status: 400, headers }); }
  }
  try {
    const result = await adminRpc<Record<string, unknown>>('stake_history_page', {
      p_user: user, p_cursor_at: cursor?.createdAt ?? null,
      p_cursor_source: cursor?.source ?? null, p_cursor_id: cursor?.id ?? null,
    });
    const next = result.nextCursor && typeof result.nextCursor === 'object' ? result.nextCursor as Record<string, unknown> : null;
    const nextCursor = next ? (() => {
      const payload = Buffer.from(JSON.stringify({ ...next, userId: user })).toString('base64url');
      return `${payload}.${signature(payload)}`;
    })() : null;
    return Response.json({ records: Array.isArray(result.records) ? result.records : [], hasMore: result.hasMore === true, nextCursor }, { headers });
  } catch { return Response.json({ code: 'STAKE_HISTORY_UNAVAILABLE' }, { status: 503, headers }); }
}
