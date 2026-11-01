import { adminDb, getFinancialOperationBlockResponse, getVerifiedSession, noStoreHeaders } from '@/lib/admin/auth';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: Request, { params }: { params: Promise<{ paymentIntentId: string }> }) {
  const session = await getVerifiedSession(request);
  if (!session) return Response.json({ code: 'SIGN_IN_REQUIRED' }, { status: 401, headers: noStoreHeaders() });
  const blocked = await getFinancialOperationBlockResponse(session.userId);
  if (blocked) return blocked;

  const { paymentIntentId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(paymentIntentId)) return Response.json({ code: 'INVALID_REQUEST' }, { status: 400, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { senderDetails?: unknown } | null;
  if (!body || typeof body.senderDetails !== 'string' || body.senderDetails.trim().length < 10 || body.senderDetails.trim().length > 3000) {
    return Response.json({ code: 'INVALID_SENDER_DETAILS', message: 'Enter at least 10 characters of payment information (up to 3000).' }, { status: 400, headers: noStoreHeaders() });
  }

  try {
    const intents = await adminDb<Array<{ id: string; user_id: string }>>(
      `payment_intents?select=id,user_id&id=eq.${encodeURIComponent(paymentIntentId)}&user_id=eq.${encodeURIComponent(session.userId)}&limit=1`);
    if (!intents.length) return Response.json({ code: 'PAYMENT_REQUEST_NOT_FOUND' }, { status: 404, headers: noStoreHeaders() });

    const profiles = await adminDb<Array<{ username: string | null }>>(
      `profiles?select=username&user_id=eq.${encodeURIComponent(session.userId)}&limit=1`);
    const username = typeof profiles[0]?.username === 'string' ? profiles[0].username : null;
    await adminDb('payment_manual_review_submissions?on_conflict=payment_intent_id', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        payment_intent_id: paymentIntentId,
        user_id: session.userId,
        user_email: session.email,
        username,
        sender_details: body.senderDetails.trim(),
        status: 'pending',
        submitted_at: new Date().toISOString(),
        reviewed_at: null,
        reviewed_by: null,
        admin_notes: null,
      }),
    });
    return Response.json({ status: 'submitted' }, { headers: noStoreHeaders() });
  } catch {
    return Response.json({ code: 'PAYMENT_REVIEW_SUBMISSION_FAILED' }, { status: 503, headers: noStoreHeaders() });
  }
}
