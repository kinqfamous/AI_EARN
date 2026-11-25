'use client';

import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { CURRENT_TERMS_VERSION } from '../terms.ts';
import { GOOGLE_CALLBACK_PATH, GOOGLE_AUTH_ERROR } from './google-auth.ts';

export type SupabaseSession = Session;
export type SupabaseMfaFactor = { id: string; factor_type?: string; status?: string; friendly_name?: string };
export type SupabaseTotpEnrollment = { id: string; totp: { qr_code: string; secret: string; uri?: string } };

const legacyStorageKey = 'aiearn-supabase-session';
const rememberPreferenceKey = 'aiearn-remember-session';
const issuedAtStorageKey = 'aiearn-auth-issued-at';
const config = () => ({
  url: process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, ''),
  key: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
});

export function getSupabaseProjectReference() {
  const url = config().url;
  try { return url ? new URL(url).hostname.split('.')[0] : null; } catch { return null; }
}
export function getTurnstileSiteKeyHint() {
  const siteKey = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim();
  return siteKey ? `${siteKey.slice(0, 8)}…${siteKey.slice(-4)}` : null;
}
export const supabaseAuthConfigured = () => Boolean(config().url && config().key);

const trustedAuthOrigins = new Set([
  'https://aiearn.chat',
  'https://testing--aiearnchat.netlify.app',
]);

function isTrustedAuthOrigin(origin: string) {
  if (trustedAuthOrigins.has(origin)) return true;
  try { const url = new URL(origin); return url.protocol === 'http:' && !url.username && !url.password && ['localhost', '127.0.0.1'].includes(url.hostname); }
  catch { return false; }
}

export function getAuthCallbackUrl(path = '/auth/callback', origin = window.location.origin) {
  if (!isTrustedAuthOrigin(origin) || !['/auth/callback', '/auth/confirm', GOOGLE_CALLBACK_PATH].includes(path)) {
    throw new Error('This site cannot complete authentication right now. Please contact support.');
  }
  return `${origin}${path}`;
}

type AuthListener = (session: Session | null, event: string) => void;
let client: SupabaseClient | null = null;
let initialized = false;
let initialization: Promise<Session | null> | null = null;
let currentSession: Session | null = null;
let sdkListenerAttached = false;
let authSessionVerification: Promise<Session | null> | null = null;
const listeners = new Set<AuthListener>();

function browserStorage() {
  // This is Supabase's supported storage adapter interface, backed only by the
  // browser's standard localStorage/sessionStorage so the existing Remember Me
  // choice keeps its behavior. Tokens are still owned and rotated by supabase-js.
  return {
    getItem(key: string) {
      const remembered = localStorage.getItem(rememberPreferenceKey) !== 'false';
      return remembered
        ? localStorage.getItem(key) ?? sessionStorage.getItem(key)
        : sessionStorage.getItem(key) ?? localStorage.getItem(key);
    },
    setItem(key: string, value: string) {
      const remembered = localStorage.getItem(rememberPreferenceKey) !== 'false';
      const target = remembered ? localStorage : sessionStorage;
      const other = remembered ? sessionStorage : localStorage;
      target.setItem(key, value);
      other.removeItem(key);
    },
    removeItem(key: string) {
      localStorage.removeItem(key);
      sessionStorage.removeItem(key);
    },
  };
}

function notifyAuthListeners(session: Session | null, event: string) {
  if (event === 'SIGNED_OUT') authSessionVerification = null;
  if (session && (event === 'SIGNED_IN' || (event === 'INITIAL_SESSION' && !browserStorage().getItem(issuedAtStorageKey)))) {
    const issuedAt = tokenIssuedAt(session.access_token);
    if (issuedAt !== null) browserStorage().setItem(issuedAtStorageKey, String(issuedAt));
  }
  if (event === 'SIGNED_OUT') browserStorage().removeItem(issuedAtStorageKey);
  currentSession = session;
  initialized = true;
  for (const listener of listeners) listener(session, event);
}

function tokenIssuedAt(accessToken: string) {
  try {
    const payload = accessToken.split('.')[1];
    const claims = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))) as { iat?: unknown };
    return typeof claims.iat === 'number' ? claims.iat : null;
  } catch { return null; }
}

export function getAuthIssuedAt() {
  const stored = browserStorage().getItem(issuedAtStorageKey);
  const parsed = stored ? Number(stored) : NaN;
  if (Number.isFinite(parsed)) return parsed;
  const session = getAuthSession();
  const issuedAt = session ? tokenIssuedAt(session.access_token) : null;
  if (issuedAt !== null) browserStorage().setItem(issuedAtStorageKey, String(issuedAt));
  return issuedAt;
}

const authFetch: typeof fetch = (input, init) => {
  const cutoff = Number(process.env.NEXT_PUBLIC_AUTH_FRESH_LOGIN_AFTER || 0);
  const requestUrl = input instanceof Request ? input.url : String(input);
  if (cutoff > 0 && requestUrl.includes('/auth/v1/token?grant_type=refresh_token')) {
    const issuedAt = getAuthIssuedAt();
    if (issuedAt === null || issuedAt < cutoff) {
      return Promise.resolve(Response.json({
        code: 'session_expired',
        msg: 'A fresh login is required by the configured security policy.',
      }, { status: 401 }));
    }
  }
  return globalThis.fetch(input, init);
};

export function getSupabaseBrowserClient() {
  if (client) return client;
  const c = config();
  if (!c.url || !c.key) throw new Error('Authentication is not configured.');
  client = createClient(c.url, c.key, {
    global: { fetch: authFetch },
    auth: {
      autoRefreshToken: true,
      persistSession: true,
      detectSessionInUrl: false,
      flowType: 'pkce',
      storageKey: `sb-${getSupabaseProjectReference() ?? 'aiearn'}-auth-token`,
      storage: browserStorage(),
    },
  });
  if (!sdkListenerAttached) {
    sdkListenerAttached = true;
    client.auth.onAuthStateChange((event, session) => notifyAuthListeners(session, event));
  }
  return client;
}

function readLegacySession(): Session | null {
  if (typeof localStorage === 'undefined' || typeof sessionStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(legacyStorageKey) ?? sessionStorage.getItem(legacyStorageKey);
    return raw ? JSON.parse(raw) as Session : null;
  } catch { return null; }
}

function removeLegacySession() {
  localStorage.removeItem(legacyStorageKey);
  sessionStorage.removeItem(legacyStorageKey);
}

/** Initialize once per browser context. Auth state callbacks only update memory and UI. */
export function initializeAuthSession(): Promise<Session | null> {
  if (initialization) return initialization;
  initialization = (async () => {
    const auth = getSupabaseBrowserClient().auth;
    const { data, error } = await auth.getSession();
    if (data.session) {
      currentSession = data.session;
      initialized = true;
      if (!browserStorage().getItem(issuedAtStorageKey)) {
        const issuedAt = tokenIssuedAt(data.session.access_token);
        if (issuedAt !== null) browserStorage().setItem(issuedAtStorageKey, String(issuedAt));
      }
      return data.session;
    }

    // Adopt existing app sessions once, without discarding them if the network
    // is temporarily unavailable while Supabase validates/rotates the refresh token.
    const legacy = readLegacySession();
    if (legacy?.access_token && legacy.refresh_token) {
      const adopted = await auth.setSession({
        access_token: legacy.access_token,
        refresh_token: legacy.refresh_token,
      });
      if (!adopted.error && adopted.data.session) {
        removeLegacySession();
        currentSession = adopted.data.session;
        initialized = true;
        if (!browserStorage().getItem(issuedAtStorageKey)) {
          const issuedAt = tokenIssuedAt(legacy.access_token);
          if (issuedAt !== null) browserStorage().setItem(issuedAtStorageKey, String(issuedAt));
        }
        return adopted.data.session;
      }
      currentSession = legacy;
      initialized = true;
      if (error) return legacy;
      return legacy;
    }

    currentSession = null;
    initialized = true;
    return null;
  })().catch(() => {
    // Keep the stored session for a later SDK retry after transient network failures.
    currentSession ??= readLegacySession();
    initialized = true;
    return currentSession;
  });
  return initialization;
}

export function subscribeAuthState(listener: AuthListener) {
  listeners.add(listener);
  if (initialized) listener(currentSession, 'INITIAL_SESSION');
  return () => { listeners.delete(listener); };
}

export function getAuthSession(): Session | null {
  return initialized ? currentSession : currentSession ?? readLegacySession();
}
export function getAccessToken() { return getAuthSession()?.access_token ?? null; }

/** Ask the SDK for the current session; it refreshes an expiring session under its cross-tab lock. */
export async function refreshAuthSession() {
  await initializeAuthSession();
  const cached = currentSession;
  try {
    const { data, error } = await getSupabaseBrowserClient().auth.getSession();
    if (data.session) currentSession = data.session;
    if (error) {
      if (error.status === 429 && cached?.expires_at && cached.expires_at > Math.floor(Date.now() / 1000)) return cached;
      throw error;
    }
    return data.session;
  } catch (error) {
    const status = typeof error === 'object' && error !== null && 'status' in error ? Number(error.status) : 0;
    if (status === 429 && cached?.expires_at && cached.expires_at > Math.floor(Date.now() / 1000)) return cached;
    throw error;
  }
}

/** Verify identity before restoring private browser display data. */
export async function verifyDisplayIdentity(session: Session): Promise<boolean> {
  const result = await getSupabaseBrowserClient().auth.getUser(session.access_token);
  if (getAuthSession()?.access_token !== session.access_token) return false;
  if ([401, 403, 404].includes(result.error?.status ?? 0)) clearAuthSession();
  return !result.error && result.data.user?.id === session.user.id;
}

/** Confirm a persisted session with Supabase Auth before using it for navigation. */
export async function verifyAuthSession() {
  const session = await refreshAuthSession();
  if (!session) return null;
  if (authSessionVerification) return authSessionVerification;
  const verification = (async () => {
    const result = await getSupabaseBrowserClient().auth.getUser();
    if (getAuthSession()?.user?.id !== session.user.id) return null;
    if (!result.error && result.data.user?.id === session.user.id) return session;
    if ([401, 403, 404].includes(result.error?.status ?? 0) || (!result.error && !result.data.user)) {
      clearAuthSession();
      return null;
    }
    // Temporary auth/network failures must not erase a still-stored Supabase
    // session or force a returning user to re-enter credentials.
    return session;
  })();
  const trackedVerification = verification.finally(() => {
    if (authSessionVerification === trackedVerification) authSessionVerification = null;
  });
  authSessionVerification = trackedVerification;
  return trackedVerification;
}

/** Force one SDK-managed refresh after the server confirms the access JWT is invalid. */
export async function refreshRejectedAccessToken() {
  await initializeAuthSession();
  const { data, error } = await getSupabaseBrowserClient().auth.refreshSession();
  if (error) {
    const code = (error.code ?? '').toLowerCase();
    const invalidRefresh = ['invalid_grant', 'refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'refresh_token_expired'].includes(code) ||
      /refresh token (was )?(not found|expired|already used)|session (not found|expired)|invalid grant/i.test(error.message ?? '');
    if (invalidRefresh) {
      clearAuthSession();
      return null;
    }
    throw error;
  }
  if (!data.session) {
    clearAuthSession();
    return null;
  }
  currentSession = data.session;
  initialized = true;
  return data.session;
}

function authErrorMessage(error: { message?: string; status?: number; code?: string; name?: string }, operation: string) {
  const status = error.status ?? 400;
  const message = error.message ?? '';
  const code = (error.code ?? '').toLowerCase();
  console.warn('[auth-diagnostic]', {
    event: 'supabase_auth_rejected', operation, status,
    errorCode: code.replace(/[^a-z0-9_-]/g, '').slice(0, 80) || null,
    projectReference: getSupabaseProjectReference(),
  });
  if (code === 'captcha_failed' || /captcha/i.test(message)) return 'Supabase could not verify the security check. Complete a fresh Turnstile challenge and retry.';
  if (code === 'over_email_send_rate_limit') return operation === 'password_recovery' ? 'Password reset email delivery is temporarily rate-limited. Please wait before requesting another reset email.' : 'Signup email delivery is temporarily rate-limited. Please wait before requesting another confirmation email.';
  if (code === 'over_request_rate_limit') {
    if (operation === 'signup') return 'Too many signup requests from this network. Wait a few minutes before trying again.';
    if (operation === 'password_login') return 'Too many login requests from this network. Wait a few minutes before trying again.';
    if (operation === 'password_recovery') return 'Too many password reset requests from this network. Wait a few minutes before trying again.';
  }
  if (status === 429) {
    if (operation === 'signup') return 'Signup is temporarily rate-limited. Wait before trying again.';
    if (operation === 'password_login') return 'Too many authentication attempts. Wait before trying again.';
    if (operation === 'password_recovery') return 'Too many password reset requests. Wait before trying again.';
    if (operation.startsWith('mfa_')) return 'Too many verification attempts. Wait before trying again.';
    return 'Supabase is temporarily rate-limiting this authentication request. Wait before trying again.';
  }
  if ((error.name === 'AuthRetryableFetchError' && !error.status) || error.status === 0 || code === 'authretryablefetcherror' || /failed to fetch|fetch failed|load failed/i.test(message)) return 'Could not connect to authentication. Check your connection, complete a fresh security check, and retry.';
  if (operation === 'password_recovery' && ['user_not_found', 'email_not_confirmed'].includes(code)) return 'The reset request could not be completed. Please try again later.';
  if (['email_send_failed', 'email_address_not_authorized'].includes(code) && operation === 'password_recovery') return 'Password reset email delivery is temporarily unavailable. Please try again later.';
  if (/already registered|user already exists|already been registered/i.test(message) || ['user_already_exists', 'email_exists'].includes(code)) return 'Account creation could not be completed. Try logging in or requesting a password reset.';
  if (/username|profiles_username_normalized_unique/i.test(message)) return 'That username is unavailable or invalid.';
  if (/invalid login credentials/i.test(message) || code === 'invalid_credentials') return 'Email or password is incorrect.';
  if (/email not confirmed/i.test(message) || code === 'email_not_confirmed') return 'Unable to sign in. Check your email and password, and confirm your email before logging in.';
  if (/password/i.test(message) || ['weak_password', 'password_too_short'].includes(code)) return 'Password does not meet the authentication requirements.';
  if (/redirect.*(allow|url)|not allowed.*redirect/i.test(message)) return 'This site cannot complete authentication right now. Please contact support.';
  if (/database error saving new user|error saving user/i.test(message)) return 'Account creation is temporarily unavailable. Please try again later.';
  if (status === 401 || status === 403 || /invalid.*api.*key|apikey/i.test(message)) return operation === 'password_update' ? 'Your recovery session has expired. Request a new reset link in this browser.' : 'Authentication could not be completed. Please try again later or contact support.';
  if (code === 'signup_disabled') return 'Account creation is currently unavailable. Please try again later.';
  if (status >= 500 && operation === 'password_recovery') return 'Password reset is temporarily unavailable. Please try again later.';
  if (status >= 500) return 'Authentication is temporarily unavailable. Please try again later.';
  if (['pkce_callback', 'password_update'].includes(operation) && ['flow_state_not_found', 'flow_state_expired', 'bad_code_verifier', 'pkce_code_verifier_not_found', 'session_not_found', 'user_not_found'].includes(code)) return 'This recovery or sign-in link is invalid or expired. Request a new link in this browser and try again.';
  return 'The authentication request could not be completed. Please try again later.';
}

export class SupabaseAuthError extends Error {
  readonly code: string | undefined;
  readonly operation: string;
  constructor(message: string, code: string | undefined, operation: string) { super(message); this.code = code; this.operation = operation; this.name = 'SupabaseAuthError'; }
}

function unwrap<T extends { error: { message?: string; status?: number; code?: string } | null }>(result: T, operation: string) {
  if (result.error) throw new SupabaseAuthError(authErrorMessage(result.error, operation), result.error.code, operation);
  return result;
}

export async function registerEmail(email: string, password: string, username: string, captchaToken: string, emailRedirectTo = getAuthCallbackUrl(), referralCode = '') {
  if (!captchaToken) throw new Error('Complete the security check before creating your account.');
  let redirect: URL;
  try { redirect = new URL(emailRedirectTo); } catch { throw new Error('This site cannot complete authentication right now. Please contact support.'); }
  if (!isTrustedAuthOrigin(redirect.origin) || redirect.username || redirect.password || !['/auth/callback', '/auth/confirm'].includes(redirect.pathname) || redirect.search || redirect.hash) throw new Error('This site cannot complete authentication right now. Please contact support.');
  localStorage.setItem(rememberPreferenceKey, 'true');
  await initializeAuthSession();
  const metadata: Record<string, string> = { username, terms_version: CURRENT_TERMS_VERSION, terms_accepted: 'true' };
  if (referralCode.trim()) metadata.referral_code = referralCode.trim().toUpperCase();
  const result = unwrap(await getSupabaseBrowserClient().auth.signUp({
    email, password,
    options: { emailRedirectTo: redirect.toString(), data: metadata, captchaToken },
  }), 'signup');
  if (result.data.session) currentSession = result.data.session;
  if (result.data.session) {
    const issuedAt = tokenIssuedAt(result.data.session.access_token);
    if (issuedAt !== null) browserStorage().setItem(issuedAtStorageKey, String(issuedAt));
  }
  return {
    access_token: result.data.session?.access_token,
    user: result.data.user,
    session: result.data.session,
  };
}

export async function resendSignupConfirmation(email: string, captchaToken: string) {
  if (!captchaToken) throw new Error('Complete the security check before requesting another verification email.');
  const result = unwrap(await getSupabaseBrowserClient().auth.resend({
    type: 'signup', email: email.trim(),
    options: { emailRedirectTo: getAuthCallbackUrl('/auth/confirm'), captchaToken },
  }), 'signup_resend');
  return result.data;
}

export async function verifySignupTokenHash(tokenHash: string) {
  if (!tokenHash || tokenHash.length > 512 || !/^[a-zA-Z0-9_-]+$/.test(tokenHash)) {
    throw new Error('This verification link is invalid or expired. Request a fresh email to try again.');
  }
  const result = unwrap(await getSupabaseBrowserClient().auth.verifyOtp({ token_hash: tokenHash, type: 'email' }), 'email_confirmation');
  const user = result.data.user;
  if (!user?.email_confirmed_at) throw new Error('Email verification could not be confirmed. Request a fresh email to try again.');
  if (result.data.session) currentSession = result.data.session;
  return { user, session: result.data.session };
}

export async function loginEmail(email: string, password: string, captchaToken: string, remember = true) {
  if (!captchaToken) throw new Error('Complete the security check before logging in.');
  localStorage.setItem(rememberPreferenceKey, String(remember));
  await initializeAuthSession();
  const result = unwrap(await getSupabaseBrowserClient().auth.signInWithPassword({
    email, password, options: { captchaToken },
  }), 'password_login');
  if (!result.data.session) throw new Error('Supabase did not create a session. Try signing in again.');
  currentSession = result.data.session;
  const issuedAt = tokenIssuedAt(result.data.session.access_token);
  if (issuedAt !== null) browserStorage().setItem(issuedAtStorageKey, String(issuedAt));
  return result.data.session;
}

export async function listMfaFactors(_accessToken?: string): Promise<SupabaseMfaFactor[]> {
  await initializeAuthSession();
  const result = unwrap(await getSupabaseBrowserClient().auth.mfa.listFactors(), 'mfa_list');
  if (!result.data) return [];
  return result.data.all;
}
export async function enrollMfaTotp(_accessToken?: string): Promise<SupabaseTotpEnrollment> {
  await initializeAuthSession();
  const result = unwrap(await getSupabaseBrowserClient().auth.mfa.enroll({ factorType: 'totp', friendlyName: 'AI EARN Admin' }), 'mfa_enroll');
  if (!result.data) throw new Error('Supabase did not return an authenticator setup code. Try again.');
  if (!result.data.id || !result.data.totp?.secret || !result.data.totp?.qr_code) throw new Error('Supabase did not return an authenticator setup code. Try again.');
  return result.data as SupabaseTotpEnrollment;
}
export async function removeMfaFactor(factorId: string, _accessToken?: string) {
  await initializeAuthSession();
  unwrap(await getSupabaseBrowserClient().auth.mfa.unenroll({ factorId }), 'mfa_unenroll');
}
export async function challengeMfaFactor(factorId: string, _accessToken?: string): Promise<string> {
  await initializeAuthSession();
  const result = unwrap(await getSupabaseBrowserClient().auth.mfa.challenge({ factorId }), 'mfa_challenge');
  if (!result.data) throw new Error('Supabase did not return an MFA challenge. Try again.');
  if (!result.data.id) throw new Error('Supabase did not return an MFA challenge. Try again.');
  return result.data.id;
}
export async function verifyMfaFactor(factorId: string, challengeId: string, code: string, _accessToken?: string) {
  await initializeAuthSession();
  const result = unwrap(await getSupabaseBrowserClient().auth.mfa.verify({ factorId, challengeId, code }), 'mfa_verify');
  if (!result.data) throw new Error('Supabase did not return an elevated session. Sign in again and retry.');
  // Supabase already persists and publishes the MFA_CHALLENGE_VERIFIED session.
  // Keep that exact AAL2 token; an immediate session refresh can replace it
  // before the protected request is retried.
  if (result.data.access_token) {
    currentSession = { ...currentSession, ...result.data } as Session;
    initialized = true;
  }
  return result.data;
}

export async function startGoogleSignIn(remember: boolean) {
  const redirectTo = getAuthCallbackUrl(GOOGLE_CALLBACK_PATH);
  const availability = await fetch('/api/auth/google', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
  if (!availability.ok) throw new Error(GOOGLE_AUTH_ERROR);
  await initializeAuthSession();
  localStorage.setItem(rememberPreferenceKey, String(remember));
  const result = unwrap(await getSupabaseBrowserClient().auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo, scopes: 'openid email profile', skipBrowserRedirect: true },
  }), 'google_oauth');
  if (!result.data.url) throw new Error(GOOGLE_AUTH_ERROR);
  window.location.assign(result.data.url);
}

export async function exchangeCallbackCode(code: string) {
  await initializeAuthSession();
  const result = unwrap(await getSupabaseBrowserClient().auth.exchangeCodeForSession(code), 'pkce_callback');
  if (!result.data.session) throw new Error('This sign-in link has expired. Return to login and try again.');
  currentSession = result.data.session;
  return result.data.session;
}
export async function requestPasswordReset(email: string, captchaToken: string) {
  if (!captchaToken.trim()) throw new Error('Complete the security check before requesting a password reset.');
  const result = unwrap(await getSupabaseBrowserClient().auth.resetPasswordForEmail(email, {
    redirectTo: `${window.location.origin}/auth/callback?next=/reset-password`,
    captchaToken,
  }), 'password_recovery');
  return result.data;
}
export async function updatePassword(password: string) {
  await initializeAuthSession();
  unwrap(await getSupabaseBrowserClient().auth.updateUser({ password }), 'password_update');
}

export function clearAuthSession() {
  localStorage.removeItem(rememberPreferenceKey);
  browserStorage().removeItem(issuedAtStorageKey);
  browserStorage().removeItem(`sb-${getSupabaseProjectReference() ?? 'aiearn'}-auth-token`);
  void getSupabaseBrowserClient().auth.signOut({ scope: 'local' }).catch(() => {});
  removeLegacySession();
  notifyAuthListeners(null, 'SIGNED_OUT');
}

export async function logout() {
  await initializeAuthSession();
  // Keep Supabase's global revocation behavior, but update local subscribers
  // immediately so navigation and public CTAs do not wait on the network.
  const auth = getSupabaseBrowserClient().auth;
  const signOut = auth.signOut();
  notifyAuthListeners(null, 'SIGNED_OUT');
  try {
    const result = await signOut;
    if (result.error) await auth.signOut({ scope: 'local' });
  } catch {
    await auth.signOut({ scope: 'local' }).catch(() => {});
  } finally {
    removeLegacySession();
    browserStorage().removeItem(issuedAtStorageKey);
    localStorage.removeItem(rememberPreferenceKey);
  }
}
