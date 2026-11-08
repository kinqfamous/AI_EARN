import { adminDb, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { uuidPattern } from '@/lib/earn-more/server';
export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
export async function GET(request: Request) {
 const context = await getManagementContext(request);
 if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
 if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });
 const roundId = new URL(request.url).searchParams.get('roundId');
 const page = Math.max(0, Math.min(10000, Number.parseInt(new URL(request.url).searchParams.get('page') ?? '0', 10) || 0));
 if (!uuidPattern.test(String(roundId))) return Response.json({ code: 'INVALID_ROUND' }, { status: 400, headers });
 try {
  const entries = await adminDb<Array<Record<string, unknown>>>(`prediction_entries?select=id,user_id,number,stake,created_at&round_id=eq.${roundId}&order=created_at.desc&limit=50&offset=${page*50}`);
  return Response.json({ entries, page, hasMore: entries.length === 50 }, { headers });
 } catch { return Response.json({ code: 'ENTRIES_UNAVAILABLE' }, { status: 503, headers }); }
}
