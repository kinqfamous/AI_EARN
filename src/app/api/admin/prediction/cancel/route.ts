import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { uuidPattern } from '@/lib/earn-more/server';
const headers = noStoreHeaders();
export async function POST(request: Request) {
 const context = await getManagementContext(request);
 if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
 if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });
 const body = await request.json().catch(() => null) as { roundId?: unknown; reason?: unknown } | null;
 if (!uuidPattern.test(String(body?.roundId)) || typeof body?.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'INVALID_CANCELLATION' }, { status: 400, headers });
 try { await adminRpc('prediction_cancel', { p_actor: context.userId, p_round_id: body.roundId, p_reason: body.reason.trim() }); return Response.json({ cancelled: true }, { headers }); }
 catch { return Response.json({ code: 'CANCELLATION_REJECTED' }, { status: 400, headers }); }
}
