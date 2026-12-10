import { adminDbConfig, adminRpc } from '@/lib/admin/auth';
import { normalizeReferralCode } from '@/lib/referrals/core';
import { usernameFormatError } from '@/lib/supabase/registration-validation';
import { googleAuthConfig, googleAuthConfigStatus } from '@/lib/supabase/google-config';
import { googleAccountState, requestCorrelationId, routeOperation, verifySupabaseAuthUser } from '@/lib/supabase/server-auth';
import { CURRENT_TERMS_VERSION } from '@/lib/terms';
import { deadlineSignal, REQUEST_DEADLINES } from '@/lib/security/request-deadline';

const reply = (code: string, status = 200, fields = {}) =>
  Response.json({ code, ...fields }, { status, headers: { 'Cache-Control': 'no-store' } });

async function googleRequest(request: Request) {
  const config = googleAuthConfig();
  const database = adminDbConfig();
  if (!config || !database.configured) return reply('GOOGLE_AUTH_UNAVAILABLE', 503);
  const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1];
  if (!bearer) return reply('AUTH_REQUIRED', 401);
  const result = await verifySupabaseAuthUser(database.url, bearer, requestCorrelationId(request), routeOperation(request));
  if (!result.ok) return result.status === 503 ? reply('GOOGLE_AUTH_UNAVAILABLE', 503) : reply('AUTH_REQUIRED', 401);
  if (typeof result.user?.id !== 'string' || typeof result.user.email !== 'string') return reply('AUTH_REQUIRED', 401);
  const state = await googleAccountState(database.url, result.user.id);
  if (state === 'ACCOUNT_RESTRICTED' || state === 'INVALID_GOOGLE_IDENTITY') return reply(state, 403);
  return { userId: result.user.id, email: result.user.email, state, captchaSecret: config.captchaSecret };
}

export async function GET(request: Request) {
  try {
    if (!request.headers.has('authorization')) {
      const { url, configured } = adminDbConfig();
      const publicKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
      const googleConfigStatus = googleAuthConfigStatus();
      if (!googleConfigStatus.enabled || !configured || !publicKey) {
        console.warn('[google-auth-availability]', {
          requestId: requestCorrelationId(request),
          configuration: googleConfigStatus,
          supabaseUrlConfigured: Boolean(url),
          supabaseServiceRoleKeyConfigured: configured,
          supabasePublicKeyConfigured: Boolean(publicKey),
          deploymentContext: process.env.CONTEXT?.trim() || process.env.NODE_ENV || 'unknown',
          branch: process.env.BRANCH?.trim() || 'unknown',
        });
        return reply('GOOGLE_AUTH_UNAVAILABLE', 503);
      }
      const settings = await fetch(`${url}/auth/v1/settings`, {
        headers: { apikey: publicKey }, cache: 'no-store', signal: deadlineSignal(REQUEST_DEADLINES.auth),
      });
      const settingsBody = settings.ok ? await settings.json() : null;
      if (!settings.ok || settingsBody?.external?.google !== true) {
        console.warn('[google-auth-availability]', {
          requestId: requestCorrelationId(request),
          settingsStatus: settings.status,
          googleProviderEnabled: settingsBody?.external?.google === true,
          deploymentContext: process.env.CONTEXT?.trim() || process.env.NODE_ENV || 'unknown',
          branch: process.env.BRANCH?.trim() || 'unknown',
        });
        return reply('GOOGLE_AUTH_UNAVAILABLE', 503);
      }
      return reply('AVAILABLE');
    }
    const session = await googleRequest(request);
    return session instanceof Response ? session : reply(session.state, 200, { email: session.email });
  } catch {
    return reply('GOOGLE_AUTH_UNAVAILABLE', 503);
  }
}

export async function POST(request: Request) {
  try {
    const session = await googleRequest(request);
    if (session instanceof Response) return session;
    const body = await request.json().catch(() => null) as {
      username?: unknown; referralCode?: unknown; termsVersion?: unknown; captchaToken?: unknown;
    } | null;
    if (!body || typeof body.username !== 'string' || body.username.length > 64 || usernameFormatError(body.username)) {
      return reply('INVALID_USERNAME', 400);
    }
    if (body.termsVersion !== CURRENT_TERMS_VERSION) return reply('TERMS_REQUIRED', 400);
    if (typeof body.referralCode !== 'string') {
      return reply('INVALID_REFERRAL', 400);
    }
    if (typeof body.captchaToken !== 'string' || !body.captchaToken || body.captchaToken.length > 2048) {
      return reply('CAPTCHA_REQUIRED', 400);
    }
    const captcha = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      body: new URLSearchParams({ secret: session.captchaSecret, response: body.captchaToken }),
      cache: 'no-store',
      signal: deadlineSignal(REQUEST_DEADLINES.auth),
    });
    if (!captcha.ok) return reply('GOOGLE_AUTH_UNAVAILABLE', 503);
    if ((await captcha.json()).success !== true) return reply('CAPTCHA_REQUIRED', 400);

    const result = await adminRpc<string>('complete_google_onboarding', {
      p_user_id: session.userId, p_username: body.username.trim(),
      p_referral_code: body.referralCode.length > 32 ? 'INVALID' : normalizeReferralCode(body.referralCode),
      p_terms_version: CURRENT_TERMS_VERSION,
    });
    if (result === 'READY' || result.startsWith('READY|')) {
      const outcome = result.split('|')[1] || (body.referralCode.trim() ? 'UNAVAILABLE' : 'NONE');
      return reply('READY', 200, { referralOutcome: outcome });
    }
    switch (result) {
      case 'USERNAME_TAKEN': return reply(result, 409);
      case 'TERMS_REQUIRED':
      case 'INVALID_USERNAME': return reply(result, 400);
      case 'ACCOUNT_RESTRICTED':
      case 'INVALID_GOOGLE_IDENTITY': return reply(result, 403);
      default: return reply('GOOGLE_AUTH_UNAVAILABLE', 503);
    }
  } catch {
    return reply('GOOGLE_AUTH_UNAVAILABLE', 503);
  }
}
