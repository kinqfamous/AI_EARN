import { adminDb, adminRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const taskId = 'x_follow_promote';
async function gate(request: Request, write = false) {
 const context = await getManagementContext(request);
 if (!isSuperAdmin(context)) return { context: null, response: Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers }) };
 if (write && !context.aal2) return { context: null, response: Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers }) };
 return { context, response: null };
}
export async function GET(request: Request) {
 const { response } = await gate(request);
 if (response) return response;
 const url = new URL(request.url);
 const submissionId = url.searchParams.get('submissionId');
 if (submissionId !== null) {
  if (!uuid.test(submissionId)) return Response.json({ code: 'INVALID_SUBMISSION' }, { status: 400, headers });
  try {
   const rows = await adminDb<Array<{ id: string; task_id: string; status: string }>>(`social_task_submissions?select=id,task_id,status&id=eq.${submissionId}&task_id=eq.${taskId}&limit=1`);
   return rows[0] ? Response.json({ submission: rows[0] }, { headers }) : Response.json({ code: 'SUBMISSION_NOT_FOUND' }, { status: 404, headers });
  } catch { return Response.json({ code: 'SOCIAL_ADMIN_UNAVAILABLE' }, { status: 503, headers }); }
 }
 const status = url.searchParams.get('status') ?? 'all';
 if (!['all','pending','approved','rejected'].includes(status)) return Response.json({ code: 'INVALID_STATUS' }, { status: 400, headers });
 const page = Number(url.searchParams.get('page') ?? '0');
 if (!Number.isSafeInteger(page) || page < 0 || page > 100000) return Response.json({ code: 'INVALID_PAGE' }, { status: 400, headers });
 try {
  const [tasks, submissions, counts] = await Promise.all([
   adminDb<Array<Record<string, unknown>>>(`social_tasks?select=*&id=eq.${taskId}`),
   adminDb<Array<Record<string, unknown>>>(`social_task_submissions?select=id,task_id,user_id,post_url,x_username,status,reward_diamonds,submitted_at,reviewed_at,reviewed_by,rejection_reason&task_id=eq.${taskId}${status === 'all' ? '' : `&status=eq.${status}`}&order=submitted_at.desc&limit=25&offset=${page*25}`),
   adminRpc<{ total: number; pending: number; approved: number; rejected: number; awarded: string }>('social_task_report', { p_task_id: taskId }),
  ]);
  const ids = [...new Set(submissions.map(row => String(row.user_id)))];
  const profiles = ids.length ? await adminDb<Array<{ user_id: string; username: string }>>(`profiles?select=user_id,username&user_id=in.(${ids.join(',')})`) : [];
  const names = new Map(profiles.map(row => [row.user_id, row.username]));
  return Response.json({ task: tasks[0], submissions: submissions.map(row => ({ ...row, username: names.get(String(row.user_id)) ?? 'Unknown user' })), counts, hasMore: submissions.length === 25 }, { headers });
 } catch { return Response.json({ code: 'SOCIAL_ADMIN_UNAVAILABLE' }, { status: 503, headers }); }
}
export async function PATCH(request: Request) {
 const { context, response } = await gate(request, true);
 if (response || !context) return response;
 const body = await request.json().catch(() => null) as { open?: unknown } | null;
 if (!body || typeof body.open !== 'boolean') return Response.json({ code: 'INVALID_TASK_STATE' }, { status: 400, headers });
 try { return Response.json({ task: await adminRpc('social_set_open', { p_actor: context.userId, p_task_id: taskId, p_open: body.open }) }, { headers }); }
 catch { return Response.json({ code: 'TASK_UPDATE_FAILED' }, { status: 503, headers }); }
}
export async function POST(request: Request) {
 const { context, response } = await gate(request, true);
 if (response || !context) return response;
 const body = await request.json().catch(() => null) as { submissionId?: unknown; action?: unknown; reason?: unknown } | null;
 if (!body || typeof body.submissionId !== 'string' || !uuid.test(body.submissionId) || !['approve','reject'].includes(String(body.action)) || (body.reason !== undefined && (typeof body.reason !== 'string' || body.reason.length > 1000))) return Response.json({ code: 'INVALID_REVIEW' }, { status: 400, headers });
 try {
  const submission = await adminRpc<{ task_id: string }>('social_review', { p_actor: context.userId, p_submission_id: body.submissionId, p_action: body.action, p_reason: body.reason ?? null });
  return Response.json({ submission }, { headers });
 } catch (error) {
  const message = error instanceof Error ? error.message : '';
  return Response.json({ code: /already reviewed/i.test(message) ? 'ALREADY_REVIEWED' : 'REVIEW_FAILED', message: /already reviewed/i.test(message) ? 'This submission was already reviewed.' : 'Review could not be completed. No reward was confirmed.' }, { status: /already reviewed/i.test(message) ? 409 : 503, headers });
 }
}
