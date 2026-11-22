import { monitorFraudAttempt } from '@/lib/fraud/automatic';
import { adminDb, adminRpc, getFinancialOperationBlockResponse, noStoreHeaders } from '@/lib/admin/auth';
import { requireUser } from '@/lib/public-api';
import { parseXPostUrl } from '@/lib/social-tasks/x-post';
export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
const taskId = 'x_follow_promote';
type Task = { id: string; title: string; description: string; reward_diamonds: string; minimum_followers: number; is_open: boolean };
type Submission = { id: string; task_id: string; post_url: string; x_username: string; status: 'pending'|'approved'|'rejected'; reward_diamonds: string; submitted_at: string; reviewed_at: string|null; rejection_reason: string|null };
export async function GET(request: Request) {
 const userId = await requireUser(request).catch(() => null);
 if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
 try {
  const [tasks, submissions] = await Promise.all([
   adminDb<Task[]>('social_tasks?select=id,title,description,reward_diamonds,minimum_followers,is_open,hidden,archived,deleted_at&order=created_at.asc'),
   adminDb<Submission[]>(`social_task_submissions?select=id,task_id,post_url,x_username,status,reward_diamonds,submitted_at,reviewed_at,rejection_reason&user_id=eq.${userId}`),
  ]);
  return Response.json({ tasks: tasks.map(task => ({ ...task, submission: submissions.find(s => s.task_id === task.id) ?? null })) }, { headers });
 } catch { return Response.json({ code: 'SOCIAL_TASKS_UNAVAILABLE' }, { status: 503, headers }); }
}
export async function POST(request: Request) {
 const userId = await requireUser(request).catch(() => null);
 if (!userId) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
 const body = await request.json().catch(() => null) as { taskId?: unknown; postUrl?: unknown; followed?: unknown; posted?: unknown } | null;
 if (!body || body.taskId !== taskId || typeof body.postUrl !== 'string' || body.followed !== true || body.posted !== true) return Response.json({ code: 'INVALID_SUBMISSION', message: 'Complete both confirmations and enter a valid X post link.' }, { status: 400, headers });
 const post = parseXPostUrl(body.postUrl);
 if (!post) return Response.json({ code: 'INVALID_POST_URL', message: 'Enter a link to a specific X post.' }, { status: 400, headers });
 const block = await getFinancialOperationBlockResponse(userId);
 if (block) return block;
 try {
  const submission = await adminRpc<Submission>('social_submit', { p_user_id: userId, p_task_id: taskId, p_post_id: post.postId, p_post_url: post.url, p_x_username: post.username, p_follow: true, p_post: true });
  return Response.json({ submission, message: 'Your X task has been submitted for manual review.' }, { status: 201, headers });
 } catch (error) {
  const message = error instanceof Error ? error.message : '';
  if (/duplicate key|unique constraint/i.test(message)) {
    await monitorFraudAttempt(userId, { type: 'social_proof', ref: taskId, postId: post.postId });
    return Response.json({ code: 'ALREADY_SUBMITTED_OR_POST_USED', message: 'This account or X post has already been submitted.' }, { status: 409, headers });
  }
  if (/Task currently closed/i.test(message)) return Response.json({ code: 'TASK_CLOSED', message: 'Task Currently Closed. Please check back later.' }, { status: 409, headers });
  return Response.json({ code: 'SUBMISSION_FAILED', message: 'The submission could not be saved. Please try again.' }, { status: 503, headers });
 }
}
