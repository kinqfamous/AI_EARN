import { adminRpc, getManagementContext, isSuperAdmin } from '@/lib/admin/auth';
import { readBlogBytes } from '@/lib/blog/admin';
import { newsletterEmail, newsletterJson } from '@/lib/email/newsletter';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';
type Subscriber = { email: string; status: string; source: string; subscribed_at: string; verified: boolean; registered: boolean; topics: string[] };
const exportBatchSize = 500;

function csvCell(value: string) {
  const safe = /^[=+\-@\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export async function GET(request: Request) {
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context) || !context.aal2) return newsletterJson({ code: 'ACCESS_DENIED' }, 403);
  const query = new URL(request.url).searchParams;
  const filter = query.get('status') ?? '';
  const search = query.get('q')?.trim() ?? '';
  const page = Number(query.get('page') || '1');
  if (!Number.isInteger(page) || page < 1 || page > 40001 || search.length > 254 ||
      !['', 'active', 'pending', 'unsubscribed', 'suppressed'].includes(filter)) return newsletterJson({ code: 'INVALID_QUERY' }, 400);
  try {
    return newsletterJson(await adminRpc('newsletter_admin', {
      p_actor: context.userId, p_query: search, p_status: filter, p_offset: (page - 1) * 25,
    }));
  } catch {
    return newsletterJson({ code: 'NEWSLETTER_UNAVAILABLE' }, 503);
  }
}

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return newsletterJson({ code: 'INVALID_ORIGIN' }, 403);
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context) || !context.aal2) return newsletterJson({ code: 'ACCESS_DENIED' }, 403);
  type Input = { email?: string; action?: string; reason?: string; cursor?: unknown };
  let body: Input | null;
  try { body = JSON.parse((await readBlogBytes(request, 4096)).toString('utf8')) as Input | null; }
  catch { return newsletterJson({ code: 'INVALID_REQUEST' }, 400); }
  if (body?.action === 'export') {
    if (typeof body.cursor !== 'string' || !/^[A-Za-z0-9_-]{0,1400}$/.test(body.cursor)) return newsletterJson({ code: 'INVALID_CURSOR' }, 400);
    const after = Buffer.from(body.cursor, 'base64url').toString('utf8');
    if (after.length > 254 || (after && !newsletterEmail.test(after)) ||
        Buffer.from(after, 'utf8').toString('base64url') !== body.cursor) return newsletterJson({ code: 'INVALID_CURSOR' }, 400);
    try {
      const rows = await adminRpc<Subscriber[]>('newsletter_admin', { p_actor: context.userId, p_export: true, p_query: after });
      const page = rows.slice(0, exportBatchSize);
      const header = after ? [] : ['Email,Status,Source,Subscribed at,Verified,Account,Preferences'];
      const lines = page.map(row => [row.email, row.status, row.source, row.subscribed_at ?? '',
        String(row.verified), row.registered ? 'Registered' : 'Guest', row.topics.join(' ')].map(csvCell).join(','));
      const next = rows.length > page.length ? Buffer.from(page[page.length - 1].email, 'utf8').toString('base64url') : '';
      const csv = [...header, ...lines].map(line => line + '\r\n').join('');
      return new Response(csv, { headers: {
        'Content-Type': 'text/csv; charset=utf-8', 'X-Newsletter-Next': next,
        'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      } });
    } catch {
      return newsletterJson({ code: 'NEWSLETTER_UNAVAILABLE' }, 503);
    }
  }
  if (!body || body.action !== 'suppress' || typeof body.email !== 'string' ||
      !newsletterEmail.test(body.email) || body.email.length > 254 || typeof body.reason !== 'string' ||
      body.reason.trim().length < 8 || body.reason.length > 250) return newsletterJson({ code: 'INVALID_SUPPRESSION' }, 400);
  try {
    return newsletterJson(await adminRpc('newsletter_admin', { p_actor: context.userId, p_email: body.email, p_reason: body.reason.trim() }));
  } catch (error) {
    if (error instanceof Error && error.message === 'INVALID_SUPPRESSION') return newsletterJson({ code: error.message }, 400);
    return newsletterJson({ code: 'NEWSLETTER_UNAVAILABLE' }, 503);
  }
}
