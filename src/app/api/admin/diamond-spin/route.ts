import { adminRpc, getManagementContext, isSuperAdmin } from '@/lib/admin/auth';
import { spinEnabled, spinError, spinFailure, spinHeaders } from '@/lib/diamond-spin/server';
import { uuidPattern } from '@/lib/earn-more/server';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return spinError('SUPER_ADMIN_REQUIRED', 403);
  const query = new URL(request.url).searchParams.get('search');
  try {
    if (query !== null) {
      if (query.trim().length < 2 || query.length > 100) return spinError('INVALID_SEARCH', 400, 'Enter at least two characters.');
      const matches = await adminRpc('diamond_spin_admin_search', { p_actor: context.userId, p_query: query });
      return Response.json(matches, { headers: spinHeaders });
    }
    const data = await adminRpc<Record<string, unknown>>('diamond_spin_admin', { p_actor: context.userId });
    return Response.json({ ...data, enabled: spinEnabled() }, { headers: spinHeaders });
  } catch (error) { return spinFailure(error); }
}

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return spinError('INVALID_ORIGIN', 403);
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return spinError('SUPER_ADMIN_REQUIRED', 403);
  if (!context.aal2) return spinError('MFA_REQUIRED', 403, 'Verify multi-factor authentication to continue.');
  const body = await request.json().catch(() => null);
  if (!body || typeof body.key !== 'string' || !uuidPattern.test(body.key)
    || !['grant', 'promotion', 'toggle', 'settings'].includes(body.action)
    || !body.values || typeof body.values !== 'object' || Array.isArray(body.values)) {
    return spinError('INVALID_REQUEST', 400, 'Check the admin request and try again.');
  }
  try {
    const result = await adminRpc('diamond_spin_admin', {
      p_actor: context.userId, p_key: body.key, p_action: body.action, p_values: body.values,
    });
    return Response.json(result, { headers: spinHeaders });
  } catch (error) { return spinFailure(error); }
}
