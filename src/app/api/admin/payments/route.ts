import { adminDb, adminRpc, getManagementContext, noStoreHeaders } from '@/lib/admin/auth';
import { paymentServiceReady } from '@/lib/payments/config';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  try {
    const [payments, manualSubmissions] = await Promise.all([
      adminDb<Array<Record<string, unknown>>>(
        'crypto_payments?select=signature,intent_id,user_id,amount_usdc_base_units,receiving_token_account,slot,block_time,status,detected_at&order=detected_at.desc&limit=100'),
      adminDb<Array<Record<string, unknown>>>(
        'payment_manual_review_submissions?select=id,payment_intent_id,user_id,user_email,username,sender_details,status,submitted_at&order=submitted_at.desc&limit=100'),
    ]);
    return Response.json({ payments, manualSubmissions, depositsEnabled: paymentServiceReady() }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'PAYMENT_QUEUE_UNAVAILABLE' }, { status: 503, headers: noStoreHeaders() }); }
}

export async function POST(request: Request) {
  const staff = await getManagementContext(request);
  if (!staff) return Response.json({ code: 'ADMIN_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  if (!staff.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers: noStoreHeaders() });
  const body = await request.json().catch(() => null) as { signature?: unknown; approve?: unknown; reason?: unknown } | null;
  if (!body || typeof body.signature !== 'string' || body.signature.length < 80 || body.signature.length > 100 ||
      typeof body.approve !== 'boolean' || typeof body.reason !== 'string' || body.reason.trim().length < 8) {
    return Response.json({ code: 'INVALID_PAYMENT_REVIEW' }, { status: 400, headers: noStoreHeaders() });
  }
  try {
    const status = await adminRpc<string>('review_usdc_payment', {
      p_actor_id: staff.userId, p_signature: body.signature, p_approve: body.approve, p_reason: body.reason.trim(),
    });
    return Response.json({ status }, { headers: noStoreHeaders() });
  } catch { return Response.json({ code: 'PAYMENT_REVIEW_REJECTED' }, { status: 409, headers: noStoreHeaders() }); }
}
