import { adminRpc, getVerifiedSession, noStoreHeaders } from '@/lib/admin/auth';
import { supabaseUserRequest, withdrawalServerConfig } from '@/lib/withdrawals/server';
import { validateFeedbackInput } from '@/lib/feedback/validation';

export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
const PAGE_SIZE = 10;

export async function GET(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const rawPage = new URL(request.url).searchParams.get('page') ?? '0';
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page) || page < 0 || page > 1000) return Response.json({ code: 'INVALID_PAGE' }, { status: 400, headers });
  try {
    const rows = await supabaseUserRequest<Array<Record<string, unknown>>>(withdrawalServerConfig(), session.bearer,
      `feedback_submissions?select=id,category,title,description,rating,affected_area,status,created_at&user_id=eq.${session.userId}&order=created_at.desc,id.desc&limit=${PAGE_SIZE + 1}&offset=${page * PAGE_SIZE}`);
    return Response.json({ items: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE, page }, { headers });
  } catch { return Response.json({ code: 'FEEDBACK_HISTORY_UNAVAILABLE' }, { status: 503, headers }); }
}

export async function POST(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'AUTH_REQUIRED' }, { status: 401, headers });
  const input = validateFeedbackInput(await request.json().catch(() => null));
  if (!input) return Response.json({ code: 'INVALID_FEEDBACK', message: 'Check the feedback fields and try again.' }, { status: 400, headers });
  try {
    const result = await adminRpc<{ id: string; createdAt: string; status: string; duplicate: boolean }>('submit_private_feedback', {
      p_user_id: session.userId, p_request_key: input.requestKey, p_category: input.category,
      p_title: input.title, p_description: input.description, p_rating: input.rating, p_affected_area: input.affectedArea,
    });
    return Response.json({ submitted: true, ...result }, { status: result.duplicate ? 200 : 201, headers });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/rate limit/i.test(message)) return Response.json({ code: 'FEEDBACK_RATE_LIMITED', message: 'You have reached the feedback limit. Please try again later.' }, { status: 429, headers });
    return Response.json({ code: 'FEEDBACK_SUBMISSION_FAILED', message: 'Feedback could not be submitted. Please try again.' }, { status: 503, headers });
  }
}
