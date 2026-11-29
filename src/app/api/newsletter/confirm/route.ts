import { adminRpc } from '@/lib/admin/auth';
import { readBlogBytes } from '@/lib/blog/admin';
import { allowEmailAction, hashEmailActionToken } from '@/lib/email/action-security';
import { newsletterToken } from '@/lib/email/newsletter';
import { emailPreferencePage } from '@/lib/email/newsletter-page';
import { isAllowedMutationOrigin } from '@/lib/security/request-origin';

export const dynamic = 'force-dynamic';
const page = (content: string, status = 200) => emailPreferencePage('Confirm your newsletter subscription', content, status);

export function GET() {
  return page(`<p id="status">Open this page from your verification email, then confirm your subscription.</p><form id="confirm" method="post" hidden><input type="hidden" name="token"><button>Confirm Subscription</button></form><noscript><p>Enable JavaScript to open your verification link.</p></noscript><script>(()=>{const token=location.hash.match(/^#t=([A-Za-z0-9_-]{43})$/)?.[1];history.replaceState(null,'',location.pathname);if(token){const form=document.getElementById('confirm');form.elements.namedItem('token').value=token;form.hidden=false;document.getElementById('status').textContent='Confirm that you want to receive AI EARN marketing emails.'}})()</script>`);
}

export async function POST(request: Request) {
  if (!isAllowedMutationOrigin(request)) return page('<p>Invalid request.</p>', 403);
  let token = '';
  try { token = new URLSearchParams((await readBlogBytes(request, 512)).toString('utf8')).get('token') ?? ''; }
  catch { return page('<p>This verification link is invalid or expired.</p>', 400); }
  if (!newsletterToken.test(token)) return page('<p>This verification link is invalid or expired.</p>', 400);
  try {
    if (!await allowEmailAction(request)) return page('<p>Too many attempts. Please try again later.</p>', 429);
    const confirmed = await adminRpc<boolean>('newsletter_confirm', { p_token_hash: hashEmailActionToken(token) });
    return confirmed
      ? page('<p>Your subscription is confirmed.</p><p><a href="/blog">Visit the AI EARN Blog</a></p>')
      : page('<p>This verification link is invalid, expired, or already used.</p>', 400);
  } catch { return page('<p>We couldn’t confirm your subscription. Please try again later.</p>', 503); }
}
