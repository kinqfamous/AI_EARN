import { z } from 'zod';
import { adminDb, adminSessionRpc, getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { TOPICS, sensitiveContent } from '@/lib/knowledge/core';

export const dynamic = 'force-dynamic';
const headers = noStoreHeaders();
const entrySchema = z.object({
  id: z.string().uuid().optional(), slug: z.string().regex(/^[a-z0-9-]{1,80}$/),
  title: z.string().trim().min(1).max(100), category: z.enum(TOPICS),
  summary: z.string().trim().min(1).max(850), content: z.string().max(12000), keywords: z.string().max(500),
  source: z.string().max(300).refine(s => /^\/(?!\/)[a-z0-9/_-]*$/.test(s) || /^https:\/\/aiearn\.chat(?:\/|$)[a-z0-9/_-]*$/i.test(s) || s === 'https://x.com/AiearnChat' || s === 'mailto:Aiearnchat@gmail.com'),
  status: z.enum(['draft', 'published', 'archived']),
}).strict();
export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  const url = new URL(request.url);
  const id = url.searchParams.get('history');
  if (id && !z.string().uuid().safeParse(id).success) return Response.json({ code: 'INVALID_ID' }, { status: 400, headers });
  try {
    if (id) return Response.json({ history: await adminDb(`ai_knowledge_history?select=id,actor,changed_at,snapshot&entry_id=eq.${id}&order=id.desc&limit=30`) }, { headers });
    const page = Number(url.searchParams.get('page') ?? '0');
    const status = url.searchParams.get('status') ?? 'all';
    const rawQuery = url.searchParams.get('q') ?? '';
    if (!Number.isSafeInteger(page) || page < 0 || page > 20000 || !['all','draft','published','archived'].includes(status) || rawQuery.length > 80) {
      return Response.json({ code: 'INVALID_KNOWLEDGE_FILTER' }, { status: 400, headers });
    }
    // Only literal search words enter a fixed PostgREST expression, never its operators.
    const query = rawQuery.replace(/[^\p{L}\p{N} -]/gu, ' ').trim();
    const pattern = encodeURIComponent(`*${query}*`);
    const filter = `${status === 'all' ? '' : `&status=eq.${status}`}${query ? `&or=(title.ilike.${pattern},slug.ilike.${pattern},keywords.ilike.${pattern})` : ''}`;
    const entries = await adminDb<unknown[]>(`ai_knowledge_entries?select=*&order=updated_at.desc,id.asc&limit=51&offset=${page * 50}${filter}`);
    return Response.json({ entries: entries.slice(0, 50), hasMore: entries.length > 50 }, { headers });
  } catch { return Response.json({ code: 'KNOWLEDGE_UNAVAILABLE' }, { status: 503, headers }); }
}
export async function POST(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  if (!context.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 24000) return Response.json({ code: 'TOO_LARGE' }, { status: 413, headers });
  const parsed = z.object({ entry: entrySchema, confirmPublic: z.boolean(), expectedVersion: z.number().int().positive().nullable() }).strict().safeParse((() => { try { return JSON.parse(raw); } catch { return null; } })());
  if (!parsed.success) return Response.json({ code: 'INVALID_KNOWLEDGE_ENTRY' }, { status: 400, headers });
  const { entry, confirmPublic, expectedVersion } = parsed.data;
  const flags = sensitiveContent(Object.values(entry).join(' '));
  if (entry.status === 'published' && (flags.length || !confirmPublic)) return Response.json({ code: 'PUBLICATION_REJECTED', flags, message: 'Resolve flagged content and confirm public suitability before publishing.' }, { status: 400, headers });
  try {
    const saved = await adminSessionRpc(context, 'admin_save_ai_knowledge', { p_entry: entry, p_confirm_public: confirmPublic, p_expected_version: expectedVersion });
    return Response.json({ entry: saved, flags }, { headers });
  } catch (error) {
    if (error instanceof Error && /Release no longer public/.test(error.message)) return Response.json({ code: 'RELEASE_ROLLED_BACK', message: 'The source release was rolled back. This article cannot be republished until its release is approved again through a newer source version.' }, { status: 409, headers });
    const conflict = (error as { databaseCode?: string }).databaseCode === '40001';
    return Response.json({ code: conflict ? 'VERSION_CONFLICT' : 'KNOWLEDGE_SAVE_FAILED', message: conflict ? 'This entry changed. Reload it before saving.' : 'Entry could not be saved. Check public content, MFA and database migration status.' }, { status: conflict ? 409 : 400, headers });
  }
}
