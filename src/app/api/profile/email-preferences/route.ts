import { adminRpc, getVerifiedSession } from '@/lib/admin/auth';
import { newsletterJson, parseTopics } from '@/lib/email/newsletter';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';
type Preferences = { topics: string[]; marketingOptIn: boolean; consentAt: string | null; suppressed: boolean };

export async function GET(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return newsletterJson({ code: 'AUTH_REQUIRED' }, 401);
  try {
    const preferences = await adminRpc<Preferences>('newsletter_account_state', { p_user_id: session.userId });
    return newsletterJson({ ...preferences, verifiedEmail: true });
  } catch { return newsletterJson({ code: 'EMAIL_PREFERENCES_UNAVAILABLE' }, 503); }
}

export async function PUT(request: Request) {
  if (!isAllowedMutationOrigin(request)) return newsletterJson({ code: 'INVALID_ORIGIN' }, 403);
  const session = await getVerifiedSession(request);
  if (!session) return newsletterJson({ code: 'AUTH_REQUIRED' }, 401);
  const body = await request.json().catch(() => null) as { marketingOptIn?: unknown; topics?: unknown } | null;
  if (!body || (body.topics !== undefined && body.marketingOptIn !== undefined)) return newsletterJson({ code: 'INVALID_PREFERENCE' }, 400);
  const topics = body.topics !== undefined ? parseTopics(body.topics)
    : typeof body.marketingOptIn === 'boolean' ? body.marketingOptIn ? ['updates', 'offers'] : [] : null;
  if (!topics) return newsletterJson({ code: 'INVALID_PREFERENCE' }, 400);
  try {
    const result = await adminRpc<Preferences>('newsletter_set_account', { p_user_id: session.userId, p_topics: topics });
    return newsletterJson({ ...result, verifiedEmail: true });
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'MARKETING_SUPPRESSED') return newsletterJson({ code }, 409);
    if (code === 'VERIFIED_EMAIL_REQUIRED') return newsletterJson({ code }, 403);
    return newsletterJson({ code: 'EMAIL_PREFERENCES_SAVE_FAILED' }, 503);
  }
}
