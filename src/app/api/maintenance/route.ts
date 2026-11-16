import { adminDb, adminDbConfig } from '@/lib/admin/auth';
export const dynamic = 'force-dynamic';
export async function GET() {
  if (!adminDbConfig().configured) return Response.json({ enabled: false }, { headers: { 'Cache-Control': 'no-store' } });
  try {
    const rows = await adminDb<Array<{ setting_value: { enabled?: boolean; message?: string } }>>('admin_platform_settings?select=setting_value&setting_key=eq.maintenance');
    const setting = rows[0]?.setting_value;
    // Public display status only. Protected operations still read uncached state.
    return Response.json({ enabled: setting?.enabled === true, message: typeof setting?.message === 'string' ? setting.message : 'AI EARN is under maintenance. Please check back soon.' }, { headers: { 'Cache-Control': 'no-store', 'Netlify-CDN-Cache-Control': 'public, s-maxage=10, must-revalidate' } });
  } catch { return Response.json({ code: 'MAINTENANCE_STATUS_UNAVAILABLE' }, { status: 503, headers: { 'Cache-Control': 'no-store' } }); }
}
