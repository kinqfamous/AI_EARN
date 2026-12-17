import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function GET(request: Request) {
  const headers = noStoreHeaders();
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'UNAUTHENTICATED' }, { status: 401, headers });
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });

  try {
    const state = await adminRpc<Record<string, unknown>>('admin_get_free_chat_reward_policy', {
      p_actor_user_id: context.userId,
    });
    return Response.json(state, { headers });
  } catch {
    return Response.json({ code: 'POLICY_STATE_UNAVAILABLE' }, { status: 503, headers });
  }
}

export async function POST(request: Request) {
  const headers = noStoreHeaders();
  if (!isAllowedMutationOrigin(request)) return Response.json({ code: 'INVALID_ORIGIN' }, { status: 403, headers });
  const context = await getManagementContext(request);
  if (!context) return Response.json({ code: 'UNAUTHENTICATED' }, { status: 401, headers });
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });

  const body = await request.json().catch(() => null) as {
    action?: unknown; reason?: unknown; operationId?: unknown; confirmed?: unknown;
  } | null;
  if ((body?.action !== 'activate' && body?.action !== 'deactivate') ||
      typeof body.reason !== 'string' || body.reason.trim().length < 8 || body.reason.trim().length > 1000 ||
      typeof body.operationId !== 'string' || !uuid.test(body.operationId) || body.confirmed !== true) {
    return Response.json({ code: 'INVALID_POLICY_ACTION' }, { status: 400, headers });
  }

  try {
    const result = await adminRpc<Record<string, unknown>>('configure_free_chat_reward_policy', {
      p_actor_user_id: context.userId,
      p_enabled: body.action === 'activate',
      p_reason: body.reason.trim(),
      p_operation_id: body.operationId,
    });
    return Response.json(result, { headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const knownConflict = message === 'Policy operation idempotency conflict' ||
      message === 'Policy is already active' || message === 'Policy is already inactive';
    return Response.json({
      code: knownConflict ? 'POLICY_ACTION_CONFLICT' : 'POLICY_ACTION_FAILED',
      message: knownConflict ? message : 'The policy action could not be recorded. Refresh the status and retry.',
    }, { status: knownConflict ? 409 : 503, headers });
  }
}
