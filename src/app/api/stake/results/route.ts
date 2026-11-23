import { createHmac, timingSafeEqual } from 'node:crypto';
import { adminDbConfig, adminRpc } from '@/lib/admin/auth';
import { gameUser, headers, uuidPattern } from '@/lib/earn-more/server';

export const dynamic = 'force-dynamic';
function sign(value: string) {
  const secret = adminDbConfig().key;
  if (!secret) throw new Error('STAKE_CURSOR_SECRET_MISSING');
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export async function GET(request: Request) {
  if (!await gameUser(request)) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const rawCursor = new URL(request.url).searchParams.get('cursor');
  let cursor: { completedAt: string; game: string; id: string } | null = null;
  if (rawCursor) {
    try {
      const [encoded, suppliedSignature, extra] = rawCursor.split('.');
      if (!encoded || !suppliedSignature || extra) throw new Error();
      const expectedSignature = sign(encoded);
      const supplied = Buffer.from(suppliedSignature);
      const expected = Buffer.from(expectedSignature);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new Error();
      const value = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
      if (typeof value.completedAt !== 'string' || !Number.isFinite(Date.parse(value.completedAt)) ||
          !['diamond_flip', 'diamond_spin'].includes(String(value.game)) || typeof value.id !== 'string' || !uuidPattern.test(value.id)) throw new Error();
      cursor = { completedAt: value.completedAt, game: String(value.game), id: value.id };
    } catch { return Response.json({ code: 'INVALID_CURSOR' }, { status: 400, headers }); }
  }
  try {
    const result = await adminRpc<Record<string, unknown>>('stake_game_results_page', {
      p_cursor_at: cursor?.completedAt ?? null,
      p_cursor_game: cursor?.game ?? null,
      p_cursor_id: cursor?.id ?? null,
    });
    const next = result.nextCursor && typeof result.nextCursor === 'object' ? result.nextCursor : null;
    return Response.json({
      results: Array.isArray(result.results) ? result.results : [],
      hasMore: result.hasMore === true,
      nextCursor: next ? (() => { const encoded = Buffer.from(JSON.stringify(next)).toString('base64url'); return `${encoded}.${sign(encoded)}`; })() : null,
    }, { headers });
  } catch { return Response.json({ code: 'STAKE_RESULTS_UNAVAILABLE' }, { status: 503, headers }); }
}
