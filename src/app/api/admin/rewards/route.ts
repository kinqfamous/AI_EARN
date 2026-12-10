import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const types = new Set(['missing_reward','support_compensation','calculation_correction','fraud_reversal']);

export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { userId?: unknown; delta?: unknown; type?: unknown; reason?: unknown; idempotencyKey?: unknown } | null;
  if (!body || typeof body.userId !== 'string' || !uuid.test(body.userId) || typeof body.delta !== 'string' || !/^-?\d+$/.test(body.delta) ||
      typeof body.type !== 'string' || !types.has(body.type) || typeof body.reason !== 'string' || body.reason.trim().length < 8 ||
      typeof body.idempotencyKey !== 'string' || !uuid.test(body.idempotencyKey)) {
    return Response.json({ code: 'INVALID_ADJUSTMENT' }, { status: 400, headers: noStoreHeaders() });
  }
  let delta: bigint;
  try { delta = BigInt(body.delta); } catch { return Response.json({ code: 'INVALID_ADJUSTMENT' }, { status: 400, headers: noStoreHeaders() }); }
  if (delta === 0n || delta < -1_000_000_000n || delta > 1_000_000_000n) return Response.json({ code: 'INVALID_ADJUSTMENT' }, { status: 400, headers: noStoreHeaders() });
  try {
    const id = await adminRpc('admin_adjust_diamonds', { p_actor_id: context.userId, p_user_id: body.userId, p_delta: delta.toString(), p_adjustment_type: body.type, p_reason: body.reason.trim(), p_idempotency_key: body.idempotencyKey });
    return Response.json({ adjustmentId: id }, { status: 201, headers: noStoreHeaders() });
  } catch (error) {
    if (error instanceof Error && /INSUFFICIENT_AVAILABLE_DIAMONDS/.test(error.message)) {
      return Response.json({ code: 'INSUFFICIENT_BALANCE' }, { status: 409, headers: noStoreHeaders() });
    }
    return Response.json({ code: 'ADJUSTMENT_REJECTED' }, { status: 409, headers: noStoreHeaders() });
  }
}
