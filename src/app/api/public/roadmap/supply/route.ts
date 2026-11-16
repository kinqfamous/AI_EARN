import { readSupply } from '@/lib/roadmap/supply-server';

export const dynamic = 'force-dynamic';
export async function GET() {
  const data = await readSupply();
  return Response.json(data, {
    status: data.status === 'verified' ? 200 : 503,
    headers: {
      'Cache-Control': data.status === 'verified' ? 'public, max-age=60, s-maxage=300' : 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
