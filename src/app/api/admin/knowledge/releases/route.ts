import { z } from 'zod';
import { adminSessionRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
const releaseId = z.string().regex(/^[a-z0-9-]{1,100}$/);
async function gate(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return { context: null, response: Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers }) };
  if (!context.aal2) return { context: null, response: Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers }) };
  return { context, response: null };
}
export async function GET(request: Request) {
  const { context, response } = await gate(request);
  if (response || !context) return response;
  const id = new URL(request.url).searchParams.get('release');
  if (id !== null && !releaseId.safeParse(id).success) return Response.json({ code: 'INVALID_RELEASE' }, { status: 400, headers });
  try { return Response.json(await adminSessionRpc(context, 'admin_ai_knowledge_release_state', { p_release_id: id }), { headers }); }
  catch { return Response.json({ code: 'RELEASE_STATE_UNAVAILABLE' }, { status: 503, headers }); }
}
export async function POST(request: Request) {
  const { context, response } = await gate(request);
  if (response || !context) return response;
  const raw = await request.text();
  if (raw.length > 2000) return Response.json({ code: 'TOO_LARGE' }, { status: 413, headers });
  const parsed = z.object({ releaseId, action: z.enum(['approve_sync','rollback']), confirmPublic: z.literal(true), expectedRevision: z.string().regex(/^[0-9]{1,20}$/) }).strict().safeParse((() => { try { return JSON.parse(raw); } catch { return null; } })());
  if (!parsed.success) return Response.json({ code: 'INVALID_RELEASE_ACTION' }, { status: 400, headers });
  const data = parsed.data;
  try {
    const result = await adminSessionRpc(context, data.action === 'approve_sync' ? 'admin_sync_ai_knowledge_release' : 'admin_rollback_ai_knowledge_release', {
      p_release_id: data.releaseId, p_confirm_public: true, p_expected_revision: data.expectedRevision,
    });
    return Response.json(result, { headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    const conflict = (error as { databaseCode?: string }).databaseCode === '40001';
    return Response.json({ code: conflict ? 'RELEASE_CONFLICT' : 'RELEASE_ACTION_REJECTED', message: /Manual content conflict/.test(message)
      ? 'A manually edited article is protected. Review the article and release metadata; automatic synchronization cannot replace it.'
      : /Stale.*version/.test(message) ? 'This source version has already been superseded. Register a newer approved version.'
      : 'The release action was not confirmed. Refresh release state and verify application, publication approval and version requirements.' }, { status: conflict ? 409 : 400, headers });
  }
}
