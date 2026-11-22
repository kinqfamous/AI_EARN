import { timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { getManagementContext, isSuperAdmin, noStoreHeaders } from '@/lib/admin/auth';
import { submitIndexNow } from '@/lib/indexnow';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
const headers = noStoreHeaders();
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('submit_existing_public_urls'), confirm: z.literal(true) }).strict(),
  z.object({ action: z.literal('deploy_changes'), eventId: z.string().regex(/^[a-zA-Z0-9._:-]{8,160}$/), paths: z.array(z.string().max(180)).min(1).max(50) }).strict(),
]);

function matchesDeployToken(request: Request): boolean {
  const expected = process.env.INDEXNOW_DEPLOY_TOKEN?.trim();
  const actual = request.headers.get('authorization')?.match(/^Bearer (.+)$/i)?.[1]?.trim();
  if (!expected || !actual) return false;
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const machineAuthorized = matchesDeployToken(request);
  const context = machineAuthorized ? null : await getManagementContext(request);
  if (!machineAuthorized && !isSuperAdmin(context)) return Response.json({ code: 'SUPER_ADMIN_REQUIRED' }, { status: 403, headers });
  if (!machineAuthorized && !context?.aal2) return Response.json({ code: 'MFA_REQUIRED' }, { status: 403, headers });
  const raw = await request.text();
  if (new TextEncoder().encode(raw).length > 12000) return Response.json({ code: 'TOO_LARGE' }, { status: 413, headers });
  const parsed = schema.safeParse((() => { try { return JSON.parse(raw); } catch { return null; } })());
  if (!parsed.success) return Response.json({ code: 'INVALID_INDEXNOW_REQUEST' }, { status: 400, headers });
  const { action } = parsed.data;
  if (action === 'submit_existing_public_urls' && machineAuthorized) return Response.json({ code: 'ADMIN_AUTH_REQUIRED' }, { status: 403, headers });
  if (action === 'deploy_changes' && !machineAuthorized) return Response.json({ code: 'DEPLOY_AUTH_REQUIRED' }, { status: 403, headers });

  const paths = action === 'submit_existing_public_urls' ? ['/', '/roadmap'] : parsed.data.paths;
  const eventId = action === 'submit_existing_public_urls' ? 'initial-public-urls-v1' : parsed.data.eventId;
  let result: Awaited<ReturnType<typeof submitIndexNow>>;
  try { result = await submitIndexNow({ paths, eventId }); }
  catch { result = { submitted: [], skipped: paths.filter(path => typeof path === 'string'), status: null }; }
  return Response.json({ accepted: result.submitted.length, skipped: result.skipped.length, status: result.status }, { headers });
}
