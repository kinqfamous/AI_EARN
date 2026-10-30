export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  return Response.json({ code: 'PAYMENTS_NOT_CONFIGURED', message: 'Payment status is unavailable until authenticated payment storage is configured.' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
}
