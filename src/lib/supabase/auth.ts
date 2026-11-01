'use client';
import { CURRENT_TERMS_VERSION } from '../terms.ts';

type SupabaseSession = { access_token: string; refresh_token: string; expires_at?: number; user?: { id: string; email?: string; user_metadata?: { username?: string; referral_code?: string } } };
export type SupabaseMfaFactor = { id: string; factor_type?: string; status?: string; friendly_name?: string };
const storageKey = 'aiearn-supabase-session';
const rememberPreferenceKey = 'aiearn-remember-session';
const config = () => ({ url: process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, ''), key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY });
export function getSupabaseProjectReference() { const url = config().url; try { return url ? new URL(url).hostname.split('.')[0] : null; } catch { return null; } }
export function getTurnstileSiteKeyHint() { const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim(); return siteKey ? `${siteKey.slice(0, 8)}…${siteKey.slice(-4)}` : null; }
export const supabaseAuthConfigured = () => Boolean(config().url && config().key);
let refreshInFlight: Promise<SupabaseSession | null> | null = null;
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function pkce() { const verifier = b64url(crypto.getRandomValues(new Uint8Array(48))); const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)); return { verifier, challenge: b64url(new Uint8Array(digest)) }; }
function save(session: SupabaseSession & { expires_in?: number }, remember = localStorage.getItem(rememberPreferenceKey) !== 'false') { if (!session.expires_at && session.expires_in) session.expires_at = Math.floor(Date.now()/1000) + session.expires_in; localStorage.setItem(rememberPreferenceKey,String(remember)); const serialized = JSON.stringify(session); if (remember) { localStorage.setItem(storageKey, serialized); sessionStorage.removeItem(storageKey); } else { sessionStorage.setItem(storageKey, serialized); localStorage.removeItem(storageKey); } }
export function getAuthSession(): SupabaseSession | null { try { return JSON.parse(localStorage.getItem(storageKey) ?? sessionStorage.getItem(storageKey) ?? 'null') as SupabaseSession | null; } catch { return null; } }
export function getAccessToken() { return getAuthSession()?.access_token ?? null; }
export async function refreshAuthSession() {
  if (refreshInFlight) return refreshInFlight;
  const session = getAuthSession();
  const freshLoginAfter = Number(process.env.NEXT_PUBLIC_AUTH_FRESH_LOGIN_AFTER || 0);
  if (session?.access_token && freshLoginAfter > 0) {
    try {
      const payload = session.access_token.split('.')[1];
      const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { iat?: unknown };
      if (typeof claims.iat !== 'number' || claims.iat < freshLoginAfter) return session;
    } catch { return session; }
  }
  if (!session?.refresh_token || !session.expires_at || session.expires_at > Math.floor(Date.now() / 1000) + 90) return session;
  refreshInFlight = (async () => {
    const persistent = Boolean(localStorage.getItem(storageKey));
    const data = await authRequest('token?grant_type=refresh_token', {
      method: 'POST', body: JSON.stringify({ refresh_token: session.refresh_token }),
    }) as SupabaseSession & { expires_in?: number };
    save(data, persistent);
    return data;
  })();
  try { return await refreshInFlight; }
  finally { refreshInFlight = null; }
}
function errorCode(value: { error_code?: string; code?: string }, headerCode?: string | null) { return (value.error_code ?? value.code ?? headerCode ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 80) || null; }
function logAuthFailure(operation: string, status: number, body: { error_code?: string; code?: string }, headerCode?: string | null) { console.warn('[auth-diagnostic]', { event: 'supabase_auth_rejected', operation, status, errorCode: errorCode(body, headerCode), projectReference: getSupabaseProjectReference() }); }
async function authRequest(path: string, init: RequestInit = {}) { const c=config(); if (!c.url || !c.key) throw new Error('Authentication is not configured.'); let r: Response; try { r=await fetch(`${c.url}/auth/v1/${path}`, { ...init, headers: { apikey:c.key, 'Content-Type':'application/json', ...init.headers }, cache:'no-store' }); } catch { throw new Error('Could not reach Supabase. Check the project URL, public key, and network connection.'); } const body=await r.json().catch(()=>({})); if(!r.ok) { const headerCode = r.headers.get('x_sb_error_code'); logAuthFailure(path.startsWith('token?grant_type=password') ? 'password_login' : path.split('?')[0], r.status, body, headerCode); throw new Error(safeAuthError(body, r.status, headerCode)); } return body; }
function safeAuthError(value: { msg?: string; message?: string; error_description?: string; error?: string; error_code?: string; code?: string }, status = 400, headerCode?: string | null) { const message=value.msg ?? value.message ?? value.error_description ?? value.error ?? ''; const code=errorCode(value, headerCode) ?? ''; if (code === 'captcha_failed') return 'Supabase could not verify the security check. Complete a fresh Turnstile challenge and retry.'; if (/already registered|user already exists|already been registered/i.test(message) || ['user_already_exists','email_exists'].includes(code)) return 'An account with this email may already exist. Try logging in.'; if (/username|profiles_username_normalized_unique/i.test(message)) return 'That username is unavailable or invalid.'; if (/invalid login credentials/i.test(message) || code === 'invalid_credentials') return 'Email or password is incorrect.'; if (/email not confirmed/i.test(message) || code === 'email_not_confirmed') return 'Please confirm your email before logging in.'; if (/password/i.test(message) || ['weak_password','password_too_short'].includes(code)) return 'Password does not meet the authentication requirements.'; if (/redirect.*(allow|url)|not allowed.*redirect/i.test(message)) return 'Supabase rejected the callback URL. Allow this site’s /auth/callback URL in Supabase Auth settings.'; if (/database error saving new user|error saving user/i.test(message)) return 'Supabase could not create the account in its database. Check that the auth/profile migrations and signup triggers are installed.'; if (status === 401 || status === 403 || /invalid.*api.*key|apikey/i.test(message)) return 'Supabase rejected the public API key. Check the project URL and publishable/anon key in .env.local.'; if (status === 429) return 'Too many authentication attempts. Wait a minute and try again.'; if (code === 'signup_disabled') return 'Email signups are disabled in this Supabase project. Enable signups under Auth settings.'; if (status >= 500 || code === 'unexpected_failure') return `Supabase returned a server/database error (${code || `HTTP ${status}`}). Check the latest Auth and Postgres logs.`; return `Supabase rejected the request (${code || `HTTP ${status}`}). Check the latest Auth logs for details.`; }
export async function registerEmail(email: string, password: string, username: string, captchaToken: string, emailRedirectTo = `${window.location.origin}/auth/callback`, referralCode = '') {
  if (!captchaToken) throw new Error('Complete the security check before creating your account.');
  const { verifier, challenge } = await pkce(); sessionStorage.setItem('aiearn-pkce-verifier',verifier);
  const c=config(); if (!c.url || !c.key) throw new Error('Authentication is not configured.');
  const url=new URL(`${c.url}/auth/v1/signup`); url.searchParams.set('redirect_to',emailRedirectTo); url.searchParams.set('code_challenge',challenge); url.searchParams.set('code_challenge_method','s256');
  const dataMetadata: Record<string,string> = { username, terms_version: CURRENT_TERMS_VERSION, terms_accepted: 'true' };
  if (referralCode.trim()) dataMetadata.referral_code = referralCode.trim().toUpperCase();
  let response: Response; try { response=await fetch(url,{method:'POST',headers:{apikey:c.key,'Content-Type':'application/json'},body:JSON.stringify({email,password,data:dataMetadata,gotrue_meta_security:{captcha_token:captchaToken}}),cache:'no-store'}); } catch { throw new Error('Could not reach Supabase. Check the project URL, public key, and network connection.'); }
  const data=await response.json().catch(()=>({})); if(!response.ok) { const headerCode = response.headers.get('x_sb_error_code'); logAuthFailure('signup', response.status, data, headerCode); throw new Error(safeAuthError(data, response.status, headerCode)); }
  if(data.access_token) save(data as SupabaseSession,true); return data as { access_token?:string; user?:unknown };
}
export async function loginEmail(email: string,password: string,captchaToken: string,remember = true) { if (!captchaToken) throw new Error('Complete the security check before logging in.'); localStorage.setItem(rememberPreferenceKey,String(remember)); const data=await authRequest('token?grant_type=password',{method:'POST',body:JSON.stringify({email,password,gotrue_meta_security:{captcha_token:captchaToken}})}) as SupabaseSession; save(data,remember); return data; }
export async function listMfaFactors(accessToken: string): Promise<SupabaseMfaFactor[]> {
  const data = await authRequest('user', {
    method: 'GET', headers: { Authorization: `Bearer ${accessToken}` },
  }) as {
    factors?: SupabaseMfaFactor[];
  };
  return Array.isArray(data.factors) ? data.factors : [];
}
export type SupabaseTotpEnrollment = { id: string; totp: { qr_code: string; secret: string; uri?: string } };
export async function enrollMfaTotp(accessToken: string): Promise<SupabaseTotpEnrollment> {
  const data = await authRequest('factors', {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ factor_type: 'totp', friendly_name: 'AI EARN Admin' }),
  }) as SupabaseTotpEnrollment;
  if (!data.id || !data.totp?.secret || !data.totp?.qr_code) throw new Error('Supabase did not return an authenticator setup code. Try again.');
  return data;
}
export async function removeMfaFactor(factorId: string, accessToken: string) {
  await authRequest(`factors/${encodeURIComponent(factorId)}`, {
    method: 'DELETE', headers: { Authorization: `Bearer ${accessToken}` },
  });
}
export async function challengeMfaFactor(factorId: string, accessToken: string): Promise<string> {
  const data = await authRequest(`factors/${encodeURIComponent(factorId)}/challenge`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}` }, body: '{}',
  }) as { id?: string };
  if (!data.id) throw new Error('Supabase did not return an MFA challenge. Try again.');
  return data.id;
}
export async function verifyMfaFactor(factorId: string, challengeId: string, code: string, accessToken: string) {
  const data = await authRequest(`factors/${encodeURIComponent(factorId)}/verify`, {
    method: 'POST', headers: { Authorization: `Bearer ${accessToken}` },
    body: JSON.stringify({ challenge_id: challengeId, code }),
  }) as SupabaseSession & { expires_in?: number };
  if (!data.access_token || !data.refresh_token) throw new Error('Supabase verified the code but did not return an elevated session. Sign in again and retry.');
  save(data);
  return data;
}
export async function exchangeCallbackCode(code:string) { const verifier=sessionStorage.getItem('aiearn-pkce-verifier');if(!verifier)throw new Error('This sign-in link has expired. Return to login and try again.');const data=await authRequest('token?grant_type=pkce',{method:'POST',body:JSON.stringify({auth_code:code,code_verifier:verifier})}) as SupabaseSession;sessionStorage.removeItem('aiearn-pkce-verifier');save(data,localStorage.getItem(rememberPreferenceKey)!=='false');return data; }
export async function requestPasswordReset(email:string) { const c=config();if(!c.url||!c.key)throw new Error('Authentication is not configured.');const {verifier,challenge}=await pkce();sessionStorage.setItem('aiearn-pkce-verifier',verifier);const url=new URL(`${c.url}/auth/v1/recover`);url.searchParams.set('code_challenge',challenge);url.searchParams.set('code_challenge_method','s256');const r=await fetch(url,{method:'POST',headers:{apikey:c.key,'Content-Type':'application/json'},body:JSON.stringify({email,redirect_to:`${window.location.origin}/auth/callback?next=/reset-password`})});if(!r.ok)throw new Error('Password reset could not be requested. Check the email address and try again.'); }
export async function updatePassword(password:string) { const token=getAccessToken();if(!token)throw new Error('Your session has expired. Sign in again before changing your password.');await authRequest('user',{method:'PUT',headers:{Authorization:`Bearer ${token}`},body:JSON.stringify({password})}); }
export function clearAuthSession() { localStorage.removeItem(storageKey); sessionStorage.removeItem(storageKey); localStorage.removeItem(rememberPreferenceKey); }
export async function logout() { const c=config();const token=getAccessToken(); if(c.url&&c.key&&token) await fetch(`${c.url}/auth/v1/logout`,{method:'POST',headers:{apikey:c.key,Authorization:`Bearer ${token}`}}).catch(()=>{});clearAuthSession(); }
