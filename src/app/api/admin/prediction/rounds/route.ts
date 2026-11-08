import { adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
const headers = noStoreHeaders();
export async function POST(request: Request) {
 const context = await getManagementContext(request);
 if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
 if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });
 const body = await request.json().catch(() => null) as { opensAt?: unknown } | null;
 const opensAt = typeof body?.opensAt === 'string' ? new Date(body.opensAt) : new Date();
 if (!Number.isFinite(opensAt.getTime())) return Response.json({ code: 'INVALID_OPENING_TIME' }, { status: 400, headers });
 try { return Response.json({ roundId: await adminRpc('prediction_create_round', { p_actor: context.userId, p_opens_at: opensAt.toISOString() }) }, { headers }); }
 catch { return Response.json({ code: 'ROUND_CREATE_REJECTED' }, { status: 400, headers }); }
}
