import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  try {
    const [config, rounds, audit, totals] = await Promise.all([
      adminDb<Array<Record<string, unknown>>>('prediction_config?select=*&id=eq.1'),
      adminDb<Array<Record<string, unknown>>>('prediction_rounds?select=id,status,entry_cost,max_user_diamonds,max_pool,fee_bps,audience,number_min,number_max,number_options,terms_version,opens_at,closes_at,seed_commitment,seed_reveal,winning_number,pool,entry_count,completed_at,last_error,created_at&order=created_at.desc&limit=50'),
      adminDb<Array<Record<string, unknown>>>('admin_audit_logs?select=action_type,target_id,reason,created_at&action_type=like.prediction_*&order=created_at.desc&limit=50'),
      adminRpc<Record<string, unknown>>('prediction_admin_report', { p_actor: context.userId }),
    ]);
    return Response.json({ config: config[0], rounds, audit, totals }, { headers });
  } catch { return Response.json({ code: 'PREDICTION_ADMIN_UNAVAILABLE' }, { status: 503, headers }); }
}
export async function PATCH(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });
  const body = await request.json().catch(() => null) as { values?: unknown; reason?: unknown } | null;
  if (!body || !body.values || typeof body.values !== 'object' || Array.isArray(body.values) || typeof body.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'INVALID_CONFIG' }, { status: 400, headers });
  const values = body.values as Record<string, unknown>;
  if ('number_min' in values || 'number_max' in values || ('number_options' in values && (!Number.isInteger(values.number_options) || Number(values.number_options) < 2 || Number(values.number_options) > 30))) return Response.json({ code: 'INVALID_NUMBER_OPTIONS' }, { status: 400, headers });
  try { return Response.json({ config: await adminRpc('prediction_update_config', { p_actor: context.userId, p_values: body.values, p_reason: body.reason.trim() }) }, { headers }); }
  catch { return Response.json({ code: 'CONFIG_REJECTED' }, { status: 400, headers }); }
}
