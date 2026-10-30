export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST() {
  // Deliberately do not acknowledge webhook events until they can be durably
  // deduplicated and queued. A 2xx here would imply that payment was recorded.
  return Response.json({ code: 'WEBHOOK_NOT_CONFIGURED', message: 'Helius webhook processing is disabled until durable payment storage and independent RPC verification are configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
}
