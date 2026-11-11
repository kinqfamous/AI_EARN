import { getManagementContext, isSuperAdmin } from '@/lib/admin/auth';
import { flipAdminDiagnostics, flipAdminFailure, flipHeaders, flipRpc } from '@/lib/diamond-flip/server';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: flipHeaders });
  try {
    const report = await flipRpc<Record<string, unknown>>('diamond_flip_admin', { p_actor: context.userId });
    return Response.json({ ...report, diagnostics: await flipAdminDiagnostics(context.userId) }, { headers: flipHeaders });
  } catch (error) { return flipAdminFailure(error, 'read'); }
}
export async function PATCH(request: Request) {
  if (!isAllowedMutationOrigin(request)) return Response.json({ code: 'INVALID_ORIGIN', message: 'Unable to verify this request. Please refresh the page and try again.', requestProcessed: false }, { status: 403, headers: flipHeaders });
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers: flipHeaders });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: flipHeaders });
  const body = await request.json().catch(() => null) as { values?: unknown; reason?: unknown; revision?:unknown; resume?:unknown; retry?:unknown } | null;
  if (!body || !body.values || typeof body.values !== 'object' || Array.isArray(body.values) || typeof body.reason !== 'string' || body.reason.trim().length < 8) return Response.json({ code: 'INVALID_CONFIG' }, { status: 400, headers: flipHeaders });
  try {
    if(body.retry&&typeof body.retry==='object'){
      const item=body.retry as {id?:unknown;kind?:unknown};
      if(typeof item.id!=='string'||! /^[0-9a-f-]{36}$/i.test(item.id)||!['flip','withdrawal'].includes(String(item.kind)))return Response.json({code:'INVALID_RECOVERY'},{status:400,headers:flipHeaders});
      await flipRpc('diamond_flip_retry',{p_actor:context.userId,p_id:item.id,p_kind:item.kind,p_reason:body.reason});
      return Response.json({ok:true},{headers:flipHeaders});
    }
    if(typeof body.revision!=='string'||!/^\d{1,18}$/.test(body.revision)||body.resume!==undefined&&typeof body.resume!=='boolean')return Response.json({code:'CONFIG_REVISION_REQUIRED'},{status:400,headers:flipHeaders});
    const report = await flipRpc<Record<string, unknown>>('diamond_flip_admin', { p_actor: context.userId, p_values: body.values, p_reason: body.reason,p_expected_revision:body.revision,p_resume:body.resume===true });
    return Response.json({ ...report, diagnostics: await flipAdminDiagnostics(context.userId) }, { headers: flipHeaders });
  }
  catch (error) { return flipAdminFailure(error, 'save'); }
}
