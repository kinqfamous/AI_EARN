import { adminRpc, getManagementContext, isSuperAdmin } from '@/lib/admin/auth';
import { emailAppUrl } from '@/lib/email/app-url';
import { escapeEmailHtml, newsletterJson, newsletterOrigin, queueMarketingCampaign } from '@/lib/email/newsletter';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
type Article = { published?: { title: string; slug: string; excerpt: string; coverId?: string; coverAlt?: string } | null };

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return newsletterJson({ code: 'INVALID_ORIGIN' }, 403);
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context) || !context.aal2) return newsletterJson({ code: 'ACCESS_DENIED' }, 403);
  const body = await request.json().catch(() => null) as { articleId?: string; subject?: string; introduction?: string;
    scheduledAt?: string | null; confirm?: boolean } | null;
  if (!body || typeof body.articleId !== 'string' || !uuid.test(body.articleId) || typeof body.subject !== 'string' ||
      !body.subject.trim() || body.subject.length > 160 || /[\x00-\x1f\x7f]/.test(body.subject) ||
      typeof body.introduction !== 'string' || body.introduction.length > 2000 ||
      (body.confirm !== undefined && typeof body.confirm !== 'boolean')) return newsletterJson({ code: 'INVALID_ANNOUNCEMENT' }, 400);
  const scheduled = body.scheduledAt ? new Date(body.scheduledAt) : null;
  if (scheduled && Number.isNaN(scheduled.getTime())) return newsletterJson({ code: 'INVALID_SCHEDULE' }, 400);
  if (body.confirm && (!process.env.EMAIL_UNSUBSCRIBE_SECRET || Buffer.byteLength(process.env.EMAIL_UNSUBSCRIBE_SECRET) < 32)) {
    return newsletterJson({ code: 'EMAIL_UNSUBSCRIBE_SECRET_REQUIRED' }, 503);
  }

  try {
    const { published } = await adminRpc<Article>('blog_admin_read', { p_actor: context.userId, p_section: 'article', p_id: body.articleId });
    if (!published || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(published.slug)) return newsletterJson({ code: 'ARTICLE_NOT_PUBLISHABLE' }, 409);
    const url = emailAppUrl('/blog/' + published.slug);
    const image = published.coverId && uuid.test(published.coverId) ? emailAppUrl('/blog/media/' + published.coverId) : null;
    const subject = body.subject.trim();
    // Escape braces as well as HTML because the email worker interpolates approved template fields.
    const literal = (value: string) => escapeEmailHtml(value).replaceAll('{', '&#123;').replaceAll('}', '&#125;');
    const textLiteral = (value: string) => value.replace(/\{\{(?=[\w]+\}\})/g, '｛｛');
    const html = `<div style="font:16px Arial,sans-serif;color:#111;background:#fff;padding:24px;border-top:6px solid #f4c430"><p><strong>AI EARN</strong></p><h1>${literal(published.title)}</h1>${image ? `<img width="600" src="${literal(image)}" alt="${literal(published.coverAlt ?? '')}" style="display:block;width:100%;max-width:600px;height:auto">` : ''}<p>${literal(body.introduction).replaceAll('\n', '<br>')}</p><p>${literal(published.excerpt)}</p><p><a href="${literal(url)}" style="color:#111;background:#f4c430;padding:12px">Read Article</a></p></div>`;
    const text = textLiteral(`AI EARN\n${published.title}\n\n${body.introduction}\n\n${published.excerpt}\n\nRead Article: ${url}`);
    const result = await queueMarketingCampaign({ actor: context.userId, articleId: body.articleId, topic: 'blog',
      subject: textLiteral(subject), html, text, origin: newsletterOrigin(url), confirm: body.confirm,
      scheduledAt: scheduled?.toISOString() ?? null });
    return newsletterJson({ ...result, preview: { subject, title: published.title, introduction: body.introduction,
      excerpt: published.excerpt, image, url } }, body.confirm && !result.alreadyQueued ? 201 : 200);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (['ARTICLE_NOT_PUBLISHABLE', 'ARTICLE_CHANGED', 'CAMPAIGN_BEFORE_ARTICLE', 'BLOG_NOT_FOUND'].includes(code)) {
      return newsletterJson({ code }, 409);
    }
    return newsletterJson({ code: 'ANNOUNCEMENT_UNAVAILABLE' }, 503);
  }
}

export async function DELETE(request: Request) {
  if (!isAllowedMutationOrigin(request)) return newsletterJson({ code: 'INVALID_ORIGIN' }, 403);
  const context = await getManagementContext(request);
  if (!isSuperAdmin(context) || !context.aal2) return newsletterJson({ code: 'ACCESS_DENIED' }, 403);
  const body = await request.json().catch(() => null) as { articleId?: string; reason?: string } | null;
  if (!body || typeof body.articleId !== 'string' || !uuid.test(body.articleId) || typeof body.reason !== 'string' ||
      body.reason.trim().length < 8 || body.reason.length > 250) return newsletterJson({ code: 'INVALID_REASON' }, 400);
  try {
    const cancelled = await adminRpc<boolean>('newsletter_cancel_announcement', {
      p_actor: context.userId, p_article_id: body.articleId, p_reason: body.reason.trim(),
    });
    return newsletterJson({ cancelled }, cancelled ? 200 : 409);
  } catch { return newsletterJson({ code: 'ANNOUNCEMENT_UNAVAILABLE' }, 503); }
}
