import { adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';

export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();

async function authorized(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return { staff: null, response: Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers }) };
  if (staff.role !== 'super_admin') return { staff: null, response: Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers }) };
  return { staff, response: null };
}

export async function GET(request: Request) {
  const { staff, response } = await authorized(request);
  if (response || !staff) return response!;
  const params = new URL(request.url).searchParams;
  const category = params.get('category') || null;
  const status = params.get('status') || null;
  const page = Number(params.get('page') || '0');
  if (category && !['experience','suggestion','issue'].includes(category) || status && !['submitted','under_review','resolved'].includes(status) || !Number.isSafeInteger(page) || page < 0 || page > 1000) return Response.json({ code: 'INVALID_QUERY' }, { status: 400, headers });
  try {
    const data = await adminRpc<{ items: Array<Record<string, unknown>>; total: number }>('admin_feedback_queue', {
      p_actor_id: staff.userId, p_category: category, p_status: status, p_limit: 20, p_offset: page * 20,
    });
    return Response.json({ ...data, page }, { headers });
  } catch { return Response.json({ code: 'FEEDBACK_QUEUE_UNAVAILABLE' }, { status: 503, headers }); }
}

export async function POST(request: Request) {
  const { staff, response } = await authorized(request);
  if (response || !staff) return response!;
  const body = await request.json().catch(() => null) as { feedbackId?: unknown; status?: unknown; note?: unknown } | null;
  if (!body || typeof body.feedbackId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.feedbackId) || !['submitted','under_review','resolved'].includes(String(body.status)) || body.note !== undefined && body.note !== null && (typeof body.note !== 'string' || body.note.trim().length > 2000)) return Response.json({ code: 'INVALID_UPDATE' }, { status: 400, headers });
  try {
    const result = await adminRpc('admin_update_feedback', { p_actor_id: staff.userId, p_feedback_id: body.feedbackId, p_status: body.status, p_note: typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null });
    return Response.json(result, { headers });
  } catch { return Response.json({ code: 'FEEDBACK_UPDATE_FAILED' }, { status: 503, headers }); }
}
