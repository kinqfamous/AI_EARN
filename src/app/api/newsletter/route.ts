import { adminRpc, getVerifiedSession } from '@/lib/admin/auth';
import { readBlogBytes } from '@/lib/blog/admin';
import { allowEmailAction } from '@/lib/email/action-security';
import { emailAppUrl } from '@/lib/email/app-url';
import { newsletterEmail, newsletterJson, newsletterOrigin, newsletterTopics } from '@/lib/email/newsletter';
import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(request: Request) {
  const session = await getVerifiedSession(request);
  if (!session) return newsletterJson({ code: 'AUTH_REQUIRED' }, 401);
  try {
    return newsletterJson(await adminRpc('newsletter_account_state', { p_user_id: session.userId }));
  } catch {
    return newsletterJson({ code: 'NEWSLETTER_UNAVAILABLE' }, 503);
  }
}

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return newsletterJson({ code: 'INVALID_ORIGIN' }, 403);
  let body: { email?: unknown; consent?: unknown; captchaToken?: unknown; source?: unknown; website?: unknown } | null;
  try { body = JSON.parse((await readBlogBytes(request, 4096)).toString('utf8')); }
  catch { return newsletterJson({ code: 'INVALID_SUBSCRIPTION' }, 400); }
  if (!body || body.consent !== true || !['home', 'blog', 'article'].includes(String(body.source))) {
    return newsletterJson({ code: 'CONSENT_REQUIRED' }, 400);
  }
  if (body.website) return newsletterJson({ accepted: true }, 202);
  try {
    if (!await allowEmailAction(request)) return newsletterJson({ code: 'RATE_LIMITED' }, 429);
    const session = await getVerifiedSession(request);
    if (session) {
      return newsletterJson(await adminRpc('newsletter_set_account', { p_user_id: session.userId, p_topics: newsletterTopics }));
    }
    if (request.headers.has('authorization')) return newsletterJson({ code: 'AUTH_REQUIRED' }, 401);
    if (typeof body.email !== 'string' || body.email.trim().length > 254 || !newsletterEmail.test(body.email.trim())) {
      return newsletterJson({ code: 'INVALID_EMAIL' }, 400);
    }
    const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
    if (!secret || !process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) return newsletterJson({ code: 'NEWSLETTER_UNAVAILABLE' }, 503);
    if (typeof body.captchaToken !== 'string' || !body.captchaToken || body.captchaToken.length > 2048) {
      return newsletterJson({ code: 'CAPTCHA_REQUIRED' }, 400);
    }
    const verification = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body: new URLSearchParams({ secret, response: body.captchaToken }),
      cache: 'no-store', signal: deadlineSignal(REQUEST_DEADLINES.auth),
    });
    if (!verification.ok) return newsletterJson({ code: 'NEWSLETTER_UNAVAILABLE' }, 503);
    const captcha = await verification.json() as { success?: boolean; action?: string };
    if (captcha.success !== true || captcha.action !== 'newsletter_subscribe') return newsletterJson({ code: 'CAPTCHA_REQUIRED' }, 400);
    await adminRpc('newsletter_request', { p_email: body.email.trim().toLowerCase(), p_source: body.source, p_origin: newsletterOrigin(emailAppUrl('/')) });
    return newsletterJson({ accepted: true }, 202);
  } catch (error) {
    if (error instanceof Error && error.message === 'MARKETING_SUPPRESSED') return newsletterJson({ code: 'MARKETING_SUPPRESSED' }, 409);
    return newsletterJson({ code: 'NEWSLETTER_UNAVAILABLE' }, 503);
  }
}
