import { paymentServiceReady } from '@/lib/payments/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  // No auth provider or transactional payment database is connected in this app.
  // Never accept a client-selected user, quote, or plan as a substitute.
  if (!paymentServiceReady()) {
    return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED', message: 'Payment requests are disabled until secure authentication, a transactional database, and on-chain verification are configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
  return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED', message: 'Payment requests are not available.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
}
