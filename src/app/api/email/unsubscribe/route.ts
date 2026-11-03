import { createHmac, timingSafeEqual } from 'node:crypto';
import { adminRpc, noStoreHeaders } from '@/lib/admin/auth';
import { hashEmailActionToken } from '@/lib/email/action-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const securityHeaders = {
  ...noStoreHeaders(),
  'Content-Type': 'text/html; charset=utf-8',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function validLegacyToken(userId: string, email: string, expiry: string, token: string) {
  const secret = process.env.EMAIL_UNSUBSCRIBE_SECRET;
  if (!secret || !/^\d{10,13}$/.test(expiry) || Number(expiry) < Date.now()) return false;
  const expected = createHmac('sha256', secret).update(`${userId}:${email.toLowerCase()}:${expiry}`).digest('hex');
  const actualBuffer = Buffer.from(token); const expectedBuffer = Buffer.from(expected);
  return actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
}

function escapeAttribute(value: string) {
  return value.replace(/[&"<>']/g, (character) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;', "'": '&#39;' })[character]!);
}

function isSameOriginFormRequest(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

function page(message: string, token = '', legacy: { userId: string; email: string; expiry: string; signature: string } | null = null, status = 200) {
  const hidden = legacy
    ? `<input type="hidden" name="u" value="${escapeAttribute(legacy.userId)}"><input type="hidden" name="e" value="${escapeAttribute(legacy.email)}"><input type="hidden" name="x" value="${escapeAttribute(legacy.expiry)}"><input type="hidden" name="t" value="${escapeAttribute(legacy.signature)}">`
    : `<input type="hidden" name="token" value="${escapeAttribute(token)}">`;
  return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Email preferences</title><body style="margin:0;background:#fafafa;color:#111;font:16px Arial,sans-serif"><main style="box-sizing:border-box;width:min(100% - 32px,560px);margin:10vh auto;padding:28px;background:#fff;border:1px solid #eee;border-top:6px solid #f4c430;border-radius:12px"><h1>AI EARN</h1><h2>Email preferences</h2><p>${message}</p>${token || legacy ? `<form method="post">${hidden}<button type="submit" style="border:0;border-radius:7px;background:#f4c430;color:#111;font-weight:700;padding:13px 18px;cursor:pointer">Unsubscribe from marketing emails</button></form>` : ''}<p>Account, security, payment, subscription, and withdrawal emails remain enabled.</p></main></body></html>`, { status, headers: securityHeaders });
}

function tokenContext(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get('t') || '';
  const userId = url.searchParams.get('u') || '';
  const email = (url.searchParams.get('e') || '').toLowerCase();
  const expiry = url.searchParams.get('x') || '';
  if (userId && email && expiry) {
    return { kind: 'legacy' as const, userId, email, expiry, signature: token };
  }
  return { kind: 'opaque' as const, token };
}

export async function GET(request: Request) {
  const context = tokenContext(request);
  if (context.kind === 'legacy') {
    if (!/^[0-9a-f-]{36}$/i.test(context.userId) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(context.email) || !validLegacyToken(context.userId, context.email, context.expiry, context.signature)) {
      return page('This unsubscribe link is invalid or has expired.');
    }
    return page('Confirm that you want to stop receiving AI EARN marketing and community emails.', '', context);
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(context.token)) return page('This unsubscribe link is invalid.');
  return page('Confirm that you want to stop receiving AI EARN marketing and community emails.', context.token);
}

export async function POST(request: Request) {
  const context = tokenContext(request);
  const raw = await request.text();
  if (raw.length > 2048) return page('This unsubscribe request is invalid.', '', null, 400);
  const form = new URLSearchParams(raw);
  const oneClick = form.get('List-Unsubscribe') === 'One-Click';
  if (!oneClick && !isSameOriginFormRequest(request)) return page('This unsubscribe request must come from the AI EARN confirmation page.', '', null, 403);
  try {
    if (context.kind === 'legacy') {
      if (!/^[0-9a-f-]{36}$/i.test(context.userId) || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(context.email) || !validLegacyToken(context.userId, context.email, context.expiry, context.signature)) {
        return page('This unsubscribe link is invalid or has expired.', '', null, 400);
      }
      const result = await adminRpc<{ status: string }>('unsubscribe_marketing_email_legacy', { p_user_id: context.userId, p_email: context.email });
      return result.status === 'unsubscribed' ? page('You are unsubscribed from AI EARN marketing and community emails.') : page('This unsubscribe link is invalid or has expired.', '', null, 400);
    }
    if (!/^[A-Za-z0-9_-]{43}$/.test(context.token) || (!oneClick && form.get('token') !== context.token)) {
      return page('This unsubscribe request is invalid.', '', null, 400);
    }
    const result = await adminRpc<{ status: string }>('unsubscribe_marketing_email', { p_token_hash: hashEmailActionToken(context.token) });
    return result.status === 'unsubscribed' ? page('You are unsubscribed from AI EARN marketing and community emails.') : page('This unsubscribe link is invalid.', '', null, 400);
  } catch {
    return page('We could not update your preference right now. Please try again later.', '', null, 503);
  }
}
