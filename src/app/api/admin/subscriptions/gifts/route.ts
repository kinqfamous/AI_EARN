import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const plans = new Set(['starter', 'basic', 'pro', 'business', 'elite']);

export async function POST(request: Request) {
  const headers = noStoreHeaders();
  if (!isAllowedMutationOrigin(request)) return Response.json({ code: 'INVALID_ORIGIN' }, { status: 403, headers });
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });

  const body = await request.json().catch(() => null) as {
    recipientUserId?: unknown; planId?: unknown; reason?: unknown; idempotencyKey?: unknown;
  } | null;
  if (typeof body?.recipientUserId !== 'string' || !uuid.test(body.recipientUserId) ||
      typeof body.planId !== 'string' || !plans.has(body.planId) ||
      typeof body.reason !== 'string' || body.reason.trim().length < 8 ||
      typeof body.idempotencyKey !== 'string' || !uuid.test(body.idempotencyKey)) {
    return Response.json({ code: 'INVALID_GIFT_REQUEST' }, { status: 400, headers });
  }

  try {
    const gift = await adminRpc<Record<string, unknown>>('admin_issue_gifted_subscription', {
      p_actor_user_id: context.userId,
      p_recipient_user_id: body.recipientUserId,
      p_plan_id: body.planId,
      p_reason: body.reason.trim(),
      p_idempotency_key: body.idempotencyKey,
    });
    return Response.json(gift, { status: 201, headers });
  } catch {
    return Response.json({ code: 'GIFT_ISSUANCE_REJECTED' }, { status: 409, headers });
  }
}

export async function DELETE(request: Request) {
  const headers = noStoreHeaders();
  if (!isAllowedMutationOrigin(request)) return Response.json({ code: 'INVALID_ORIGIN' }, { status: 403, headers });
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });

  const body = await request.json().catch(() => null) as { giftId?: unknown; reason?: unknown } | null;
  if (typeof body?.giftId !== 'string' || !uuid.test(body.giftId) ||
      typeof body.reason !== 'string' || body.reason.trim().length < 8) {
    return Response.json({ code: 'INVALID_GIFT_REVOCATION' }, { status: 400, headers });
  }
  try {
    const result = await adminRpc<Record<string, unknown>>('admin_revoke_gifted_subscription', {
      p_actor_user_id: context.userId, p_gift_id: body.giftId, p_reason: body.reason.trim(),
    });
    return Response.json(result, { headers });
  } catch {
    return Response.json({ code: 'GIFT_REVOCATION_REJECTED' }, { status: 409, headers });
  }
}
