export const config = { schedule: '0 0 * * *' };

export default async function careersInventoryDaily(_request, context) {
 if (process.env.CAREERS_INVENTORY_DAILY_ENABLED !== 'true') return new Response(null, { status: 204 });
 const secret = process.env.CAREERS_INVENTORY_SCHEDULER_SECRET?.trim();
 const site = new URL(context.site.url);
 if (!secret || secret.length < 32 || site.protocol !== 'https:') {
  throw Error('CAREERS_INVENTORY_SCHEDULER_CONFIGURATION');
 }
 const response = await fetch(new URL('/api/internal/careers-inventory', site), {
  method: 'POST',
  headers: { 'X-Careers-Scheduler-Secret': secret },
  redirect: 'error',
  signal: AbortSignal.timeout(27000),
 });
 if (!response.ok) throw Error(`CAREERS_INVENTORY_SCHEDULER_HTTP_${response.status}`);
 return response;
}
