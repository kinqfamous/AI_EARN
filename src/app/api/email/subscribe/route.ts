import { adminRpc, noStoreHeaders } from '@/lib/admin/auth';
import { allowEmailAction, hashEmailActionToken } from '@/lib/email/action-security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const securityHeaders = {
  ...noStoreHeaders(),
  'Content-Type': 'text/html; charset=utf-8',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function isSameOriginFormRequest(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  try { return new URL(origin).origin === new URL(request.url).origin; }
  catch { return false; }
}

function page(message = 'Checking this invitation…', status = 200) {
  return new Response(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Subscribe to AI EARN Updates</title><body style="margin:0;background:#fafafa;color:#111;font:16px Arial,sans-serif"><main style="box-sizing:border-box;width:min(100% - 32px,560px);margin:10vh auto;padding:28px;background:#fff;border:1px solid #eee;border-top:6px solid #f4c430;border-radius:12px"><h1 style="margin-top:0">AI EARN</h1><h2>Subscribe to AI EARN Updates</h2><p>Receive product announcements, new features, community news, promotions, and special offers by email.</p><p id="status" role="status">${message}</p><form id="confirmation" method="post" action="/api/email/subscribe" hidden><input type="hidden" name="token"><button name="decision" value="confirm" style="border:0;border-radius:7px;background:#f4c430;color:#111;font-weight:700;padding:13px 18px;cursor:pointer">Confirm Subscription</button> <button name="decision" value="decline" formnovalidate style="border:1px solid #ddd;border-radius:7px;background:#fff;color:#111;padding:13px 18px;cursor:pointer">No Thanks</button></form><noscript><p>Enable JavaScript to securely review and confirm this invitation.</p></noscript></main><script>(()=>{const match=location.hash.match(/^#t=([A-Za-z0-9_-]{43})$/);const token=match?.[1];history.replaceState(null,document.title,location.pathname);const status=document.getElementById('status');const form=document.getElementById('confirmation');if(!token){status.textContent='This invitation is invalid or has expired.';return}form.elements.namedItem('token').value=token;fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({action:'preview',token})}).then(r=>r.json()).then(data=>{const messages={ready:'Please choose whether to subscribe.',already_subscribed:'This address is already subscribed to AI EARN marketing updates.',expired:'This invitation has expired. No preference was changed.',invalid:'This invitation is invalid or has expired.',already_used:'This invitation has already been used.',suppressed:'This address cannot be subscribed because it is suppressed from marketing delivery.',unverified:'This invitation is no longer valid for this email address.'};status.textContent=messages[data.status]||'The invitation could not be checked. Please try again later.';if(data.status==='ready')form.hidden=false}).catch(()=>{status.textContent='The invitation could not be checked. Please try again later.'})})();</script></body></html>`, { status, headers: securityHeaders });
}

export async function GET() {
  return page();
}

export async function POST(request: Request) {
  if (!isSameOriginFormRequest(request)) return page('This invitation request must come from the AI EARN confirmation page.', 403);
  const raw = await request.text();
  if (raw.length > 2048) return Response.json({ status: 'invalid' }, { status: 400, headers: noStoreHeaders() });
  const form = new URLSearchParams(raw);
  const token = form.get('token') || '';
  const action = form.get('action');
  const decision = form.get('decision');
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return action === 'preview'
    ? Response.json({ status: 'invalid' }, { headers: noStoreHeaders() })
    : page('This invitation is invalid or has expired. No preference was changed.', 400);
  try {
    if (!process.env.EMAIL_UNSUBSCRIBE_SECRET || Buffer.byteLength(process.env.EMAIL_UNSUBSCRIBE_SECRET) < 32) {
      return action === 'preview' ? Response.json({ status: 'unavailable' }, { status: 503, headers: noStoreHeaders() }) : page('Subscription confirmation is temporarily unavailable. Please try again later.', 503);
    }
    if (!await allowEmailAction(request)) return action === 'preview'
      ? Response.json({ status: 'rate_limited' }, { status: 429, headers: noStoreHeaders() })
      : page('Too many attempts. Please wait a little while and try again.', 429);
    const tokenHash = hashEmailActionToken(token);
    if (action === 'preview') {
      const result = await adminRpc<{ status: string }>('get_marketing_invitation_status', { p_token_hash: tokenHash });
      return Response.json(result, { headers: noStoreHeaders() });
    }
    if (decision !== 'confirm' && decision !== 'decline') return page('Choose Confirm Subscription or No Thanks.', 400);
    const result = await adminRpc<{ status: string }>('confirm_marketing_email_invitation', { p_token_hash: tokenHash, p_confirm: decision === 'confirm' });
    const messages: Record<string,string> = {
      subscribed: 'You are subscribed to AI EARN marketing updates. You can change this preference in Settings at any time.',
      already_subscribed: 'This address is already subscribed to AI EARN marketing updates.',
      declined: 'No changes were made. You will not be subscribed.',
      expired: 'This invitation has expired. No preference was changed.',
      invalid: 'This invitation is invalid or has expired. No preference was changed.',
      already_used: 'This invitation has already been used. No further changes were made.',
      suppressed: 'This address cannot be subscribed because it is suppressed from marketing delivery.',
      unverified: 'This invitation is no longer valid for this email address.',
    };
    return page(messages[result.status] || 'The request could not be completed. No preference was changed.');
  } catch {
    return page('We could not update your preference right now. Please try again later.', 503);
  }
}
